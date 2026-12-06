// Live Activity device registry, payload size-fitting ladder, and relay delivery.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { encryptActivityEnvelope } from "./activity-envelope.js";
import { parseActivityRowLayout } from "./activity-rows.js";
import { optionalText } from "./display-text.js";
import { APNS_ENVIRONMENTS, KEY_BYTES, postRelayPush, writeAtomic } from "./hook-runtime.js";
import { deliversToSession } from "./session.js";

export const ACTIVITY_TOKEN_PATTERN = /^[0-9a-f]{16,200}$/;
export const CT_BUDGET = 2800;
export const APNS_PAYLOAD_BUDGET = 4096;
export const RELAY_REQUEST_BUDGET = 8192;
export const STALE_AFTER_SECONDS = 900;

/**
 * Devices whose registration entry carries a usable Live Activity token.
 * `notify` flags do not apply; a missing `live_activity` object means skip.
 * Only entries delivered to this hook's herdr session count (src/session.js).
 */
export function readActivityDevices(configDir, session) {
  let file;
  try {
    file = JSON.parse(readFileSync(join(configDir, "notifications.json"), "utf8"));
  } catch {
    return [];
  }
  if (file?.v !== 1 || !Array.isArray(file.devices)) return [];
  const devices = [];
  for (const entry of file.devices) {
    if (!deliversToSession(entry, session)) continue;
    const live = entry?.live_activity;
    if (typeof live !== "object" || live === null || Array.isArray(live)) continue;
    if (typeof live.token !== "string" || !ACTIVITY_TOKEN_PATTERN.test(live.token)) continue;
    const env = APNS_ENVIRONMENTS.has(live.env) ? live.env : entry.env;
    if (!APNS_ENVIRONMENTS.has(env)) continue;
    const key = typeof entry.key === "string" ? Buffer.from(entry.key, "base64url") : null;
    if (key?.length !== KEY_BYTES) continue;
    devices.push({
      token: live.token,
      env,
      key,
      pinnedPaneIds: live.pinned_pane_ids,
      rowLayout: parseActivityRowLayout(live.row_layout),
      rowHostName: optionalText(live.host_name),
    });
  }
  return devices;
}

/**
 * Drop `live_activity` from matching device entries, preserving the alert
 * token, key, notify flags, and any field this plugin does not understand.
 */
export function pruneLiveActivity(configDir, tokens) {
  const path = join(configDir, "notifications.json");
  let file;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return;
  }
  if (file?.v !== 1 || !Array.isArray(file.devices)) return;
  let changed = false;
  const next = file.devices.map((entry) => {
    if (!tokens.has(entry?.live_activity?.token)) return entry;
    changed = true;
    const { live_activity: _dropped, ...rest } = entry;
    return rest;
  });
  if (!changed) return;
  writeAtomic(path, `${JSON.stringify({ ...file, devices: next }, null, 2)}\n`);
}

export function dropTitles(plaintextObject) {
  return {
    agents: plaintextObject.agents.map((agent) => {
      const entry = {};
      entry.kind = agent.kind;
      entry.pane = agent.pane;
      if (Array.isArray(agent.rows)) entry.rows = agent.rows;
      entry.status = agent.status;
      if (typeof agent.workspace === "string" && agent.workspace.length > 0) {
        entry.workspace = agent.workspace;
      }
      return entry;
    }),
    host: plaintextObject.host,
    v: plaintextObject.v,
  };
}

export function emptyAgents(plaintextObject) {
  return { agents: [], host: plaintextObject.host, v: plaintextObject.v };
}

export function plaintextAtStep(plaintextObject, step) {
  if (step <= 0) return plaintextObject;
  if (step === 1) return dropTitles(plaintextObject);
  if (step === 2) {
    const content = dropTitles(plaintextObject);
    content.agents = content.agents.map(({ rows, ...agent }) => agent);
    return content;
  }
  return emptyAgents(plaintextObject);
}

export function projectedApnsBytes(envelope, { event, timestamp, counts }) {
  const apns = {
    aps: {
      timestamp,
      event,
      "content-state": { counts, envelope: JSON.parse(envelope) },
    },
  };
  if (event === "update") apns.aps["stale-date"] = timestamp + STALE_AFTER_SECONDS;
  else apns.aps["dismissal-date"] = timestamp;
  return Buffer.byteLength(JSON.stringify(apns));
}

export function relayBody({ device, event, priority, timestamp, counts, envelope }) {
  const body = {
    kind: "liveactivity",
    token: device.token,
    env: device.env,
    event,
    priority,
    timestamp,
    counts,
    envelope,
  };
  if (event === "update") body.stale_date = timestamp + STALE_AFTER_SECONDS;
  else body.dismissal_date = timestamp;
  return body;
}

export function envelopeFits(envelope, request) {
  let parsed;
  try {
    parsed = JSON.parse(envelope);
  } catch {
    return false;
  }
  if (typeof parsed.ct === "string" && parsed.ct.length > CT_BUDGET) return false;
  if (projectedApnsBytes(envelope, request) > APNS_PAYLOAD_BUDGET) return false;
  const body = JSON.stringify(relayBody({ ...request, envelope }));
  if (Buffer.byteLength(body) > RELAY_REQUEST_BUDGET) return false;
  return true;
}

export function sealFitting(plaintextObject, device, request) {
  let step = 0;
  let envelope = encryptActivityEnvelope(plaintextAtStep(plaintextObject, step), device.key);
  const sized = { ...request, device };
  while (step < 3 && !envelopeFits(envelope, sized)) {
    step += 1;
    envelope = encryptActivityEnvelope(plaintextAtStep(plaintextObject, step), device.key);
  }
  return { envelope, step };
}

export async function deliver(config, device, plaintextObject, request, options = {}) {
  let { envelope, step } = sealFitting(plaintextObject, device, request);
  while (true) {
    const outcome = await postRelayPush({
      relayUrl: config.relayUrl,
      body: relayBody({ ...request, device, envelope }),
      tokenForLog: device.token,
      retryDelayMs: config.retryDelayMs,
      handleRelayOrigin413: true,
      fetchFn: options.fetchFn,
      sleepFn: options.sleepFn,
    });
    if (outcome === "ok" || outcome === "pruned") return outcome;
    if (outcome === "too_large" && step < 3) {
      step += 1;
      envelope = encryptActivityEnvelope(plaintextAtStep(plaintextObject, step), device.key);
      continue;
    }
    throw new Error(`push for token ${device.token.slice(0, 8)}… failed: payload too large`);
  }
}
