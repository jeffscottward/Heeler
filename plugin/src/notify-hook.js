#!/usr/bin/env node
// Agent Notification notify hook (ADR 0008).
//
// herdr invokes this script through the manifest [[events]] hook on
// pane.agent_status_changed, one short-lived process per event. The flow:
//
//   event JSON ──> debounce sleep ──> re-check status via HERDR_BIN_PATH
//     ──> dedupe per pane (HERDR_PLUGIN_STATE_DIR) ──> read registration file
//     ──> encrypt envelope per device ──> POST to the Push Relay per token
//
// Only Blocked and Done transitions notify; every other confirmed transition
// just re-arms the pane's dedupe marker. herdr's status detection is
// heuristic and can flap, so nothing is sent unless the status still holds
// after the debounce.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { forDisplay, optionalText } from "./display-text.js";
import {
  APNS_ENVIRONMENTS,
  KEY_BYTES,
  isMainModule,
  parseStatusEvent,
  postRelayPush,
  requireEnv,
  runHerdr,
  writeAtomic,
} from "./hook-runtime.js";
import { readNotificationConfig } from "./notification-config.js";
import { encryptNotificationEnvelope } from "./notification-envelope.js";
import { deliversToSession, hookSession, sessionStateDir } from "./session.js";
import { refreshSidebarSnapshotForEvent } from "./sidebar-config.js";

// Statuses that notify (ADR 0008: Working/Idle transitions never do), keyed
// by the registration file's per-device `notify` preference flag they gate on.
const NOTIFY_FLAG_BY_STATUS = { blocked: "blocked", done: "done" };

/**
 * Read the Notification Registration file (`notifications.json`, contract in
 * README.md). Absent, corrupt, or foreign-version files mean "send nothing";
 * a malformed device entry is skipped, never fatal for its neighbors. Only
 * entries delivered to this hook's herdr session count (src/session.js).
 */
export function readEligibleDevices(configDir, status, session) {
  const flag = NOTIFY_FLAG_BY_STATUS[status];
  let file;
  try {
    file = JSON.parse(readFileSync(join(configDir, "notifications.json"), "utf8"));
  } catch {
    return [];
  }
  if (file?.v !== 1 || !Array.isArray(file.devices)) return [];
  const devices = [];
  for (const entry of file.devices) {
    if (typeof entry?.token !== "string" || entry.token.length === 0) continue;
    if (!deliversToSession(entry, session)) continue;
    if (!APNS_ENVIRONMENTS.has(entry.env)) continue;
    // Per the v1 contract a missing notify flag means do not send (fail closed).
    if (entry.notify?.[flag] !== true) continue;
    const key = typeof entry.key === "string" ? Buffer.from(entry.key, "base64url") : null;
    if (key?.length !== KEY_BYTES) continue;
    devices.push({ token: entry.token, env: entry.env, key });
  }
  return devices;
}

/** Remove dead tokens (APNs 410 Unregistered) from notifications.json atomically. */
export function pruneTokens(configDir, tokens) {
  const path = join(configDir, "notifications.json");
  let file;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return;
  }
  if (file?.v !== 1 || !Array.isArray(file.devices)) return;
  const kept = file.devices.filter((entry) => !tokens.has(entry?.token));
  if (kept.length === file.devices.length) return;
  writeAtomic(path, `${JSON.stringify({ ...file, devices: kept }, null, 2)}\n`);
}

function statePath(stateDir, paneId) {
  return join(stateDir, "notify", `${Buffer.from(paneId, "utf8").toString("base64url")}.json`);
}

export function readLastNotified(stateDir, paneId) {
  try {
    const state = JSON.parse(readFileSync(statePath(stateDir, paneId), "utf8"));
    return typeof state?.last_notified_status === "string" ? state.last_notified_status : null;
  } catch {
    return null;
  }
}

export function writeLastNotified(stateDir, paneId, status) {
  mkdirSync(join(stateDir, "notify"), { recursive: true });
  writeAtomic(
    statePath(stateDir, paneId),
    JSON.stringify({ pane: paneId, last_notified_status: status }),
  );
}

export function clearLastNotified(stateDir, paneId) {
  rmSync(statePath(stateDir, paneId), { force: true });
}

/**
 * Re-check the pane's current Agent Status through the herdr CLI.
 * Returns null when the agent is gone (`agent_not_found`); any other failure
 * throws, so an un-runnable re-check fails closed instead of notifying blind.
 */
export async function currentAgentStatus(binPath, paneId, options) {
  const result = await runHerdr(binPath, ["agent", "get", paneId], options);
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = null;
  }
  if (result.code !== 0) {
    if (parsed?.error?.code === "agent_not_found") return null;
    throw new Error(
      `status re-check failed (exit ${result.code}): ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  const agent = parsed?.result?.agent;
  if (typeof agent?.agent_status !== "string") {
    throw new Error("status re-check returned no agent_status");
  }
  return {
    status: agent.agent_status.toLowerCase(),
    agentKind: optionalText(agent.agent),
    workspaceId: optionalText(agent.workspace_id),
    // Prefer the stripped title: the raw one carries herdr's spinner glyphs.
    title: optionalText(agent.terminal_title_stripped) ?? optionalText(agent.terminal_title),
  };
}

/** Resolve a workspace's display label; decorative only so failures yield null. */
export async function workspaceLabel(binPath, workspaceId, options) {
  if (workspaceId === null) return null;
  try {
    const result = await runHerdr(binPath, ["workspace", "get", workspaceId], options);
    if (result.code !== 0) return null;
    return optionalText(JSON.parse(result.stdout)?.result?.workspace?.label);
  } catch {
    return null;
  }
}

/**
 * Keyed `apns-collapse-id` (16 bytes -> 22 chars) so newer status replaces
 * older notifications for the same pane without leaking pane ids to the relay.
 */
export function collapseKeyFor(key, paneId) {
  return createHash("sha256")
    .update(key)
    .update("HERDR-NOTIFY-COLLAPSE:")
    .update(paneId, "utf8")
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

export async function runNotifyHook({
  env = process.env,
  sleepFn = sleep,
  nowFn = Date.now,
  fetchFn = fetch,
  spawnFn,
} = {}) {
  const configDir = requireEnv("HERDR_PLUGIN_CONFIG_DIR", env);
  refreshSidebarSnapshotForEvent(configDir);
  const eventJson = requireEnv("HERDR_PLUGIN_EVENT_JSON", env);
  const session = hookSession(env);
  const stateDir = sessionStateDir(requireEnv("HERDR_PLUGIN_STATE_DIR", env), session);
  const binPath = requireEnv("HERDR_BIN_PATH", env);

  const event = parseStatusEvent(eventJson);
  const timestamp = Math.floor(nowFn() / 1000);
  const config = readNotificationConfig(configDir);
  const notifyWorthy = event.status in NOTIFY_FLAG_BY_STATUS;

  // Cheap exits before burning a 5 s debounce process on a no-op.
  const lastNotified = readLastNotified(stateDir, event.paneId);
  if (notifyWorthy && lastNotified === event.status) return;
  if (!notifyWorthy && lastNotified === null) return;
  if (notifyWorthy && readEligibleDevices(configDir, event.status, session).length === 0) return;

  await sleepFn(config.debounceMs);
  const herdrOpts = spawnFn ? { spawnFn } : undefined;
  const current = await currentAgentStatus(binPath, event.paneId, herdrOpts);
  if (current === null) {
    clearLastNotified(stateDir, event.paneId);
    return;
  }
  if (current.status !== event.status) return;

  if (!notifyWorthy) {
    clearLastNotified(stateDir, event.paneId);
    return;
  }
  if (readLastNotified(stateDir, event.paneId) === event.status) return;
  const devices = readEligibleDevices(configDir, event.status, session);
  if (devices.length === 0) return;

  const workspaceId = current.workspaceId ?? event.workspaceId;
  const payload = {
    paneId: event.paneId,
    agentKind: event.agentKind ?? current.agentKind ?? "unknown",
    status: event.status,
    timestamp,
    project: forDisplay(await workspaceLabel(binPath, workspaceId, herdrOpts)),
    title: forDisplay(current.title ?? event.title),
  };
  const pruned = new Set();
  const failures = [];
  let delivered = false;
  for (const device of devices) {
    const envelope = encryptNotificationEnvelope(payload, device.key);
    const collapse = collapseKeyFor(device.key, event.paneId);
    try {
      const outcome = await postRelayPush({
        relayUrl: config.relayUrl,
        body: { token: device.token, env: device.env, envelope, collapse },
        tokenForLog: device.token,
        retryDelayMs: config.retryDelayMs,
        handleRelayOrigin413: false,
        fetchFn,
        sleepFn,
      });
      if (outcome === "ok") delivered = true;
      else pruned.add(device.token);
    } catch (error) {
      failures.push(error.message);
    }
  }
  if (pruned.size > 0) pruneTokens(configDir, pruned);
  if (delivered) writeLastNotified(stateDir, event.paneId, event.status);
  if (failures.length > 0) throw new Error(failures.join("; "));
}

if (isMainModule(import.meta.url)) {
  runNotifyHook().catch((error) => {
    console.error(`notify-hook: ${error.message}`);
    process.exit(1);
  });
}
