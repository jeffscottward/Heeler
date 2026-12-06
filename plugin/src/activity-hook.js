#!/usr/bin/env node
// Live Activity update hook (docs/agents/live-activity-contract.md).
//
// herdr invokes this script through a second [[events]] hook on
// pane.agent_status_changed, independent of the alert notify hook. The flow:
//
//   event JSON ──> cheap exits (no live_activity / already ended)
//     ──> latest-wins debounce via activity/claim.json
//     ──> herdr agent list ──> suppress unchanged {pane: status}
//     ──> seal one envelope per device ──> POST kind=liveactivity
//
// Devices without a plausible `live_activity` registration send nothing;
// `notify` flags do not gate this path. APNs 410 clears only that field.

import { setTimeout as sleep } from "node:timers/promises";

import { deliver, pruneLiveActivity, readActivityDevices } from "./activity-delivery.js";
import {
  ELIGIBLE_STATUSES,
  buildActivityState,
  eligibleStatusMap,
  hasNewlyBlocked,
  sameStatusMap,
  shortHostName,
} from "./activity-state.js";
import {
  claimSuperseded,
  devicePreferences,
  listAgents,
  listRowContext,
  listWorkspaceLabels,
  readClaim,
  readLastState,
  writeClaim,
  writeLastState,
} from "./activity-store.js";
import { isMainModule, parseStatusEvent, requireEnv } from "./hook-runtime.js";
import { readNotificationConfig } from "./notification-config.js";
import { hookSession, sessionStateDir } from "./session.js";
import { refreshSidebarSnapshotForEvent } from "./sidebar-config.js";

export async function runActivityHook({
  env = process.env,
  sleepFn = sleep,
  nowFn = Date.now,
  pid = process.pid,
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
  const config = readNotificationConfig(configDir);

  // Cheap exits before burning a debounce process on a no-op.
  if (readActivityDevices(configDir, session).length === 0) return;
  const lastState = readLastState(stateDir);
  if (lastState?.ended === true && !ELIGIBLE_STATUSES.has(event.status)) return;

  const claim = { pid, claimed_at_ms: nowFn() };
  writeClaim(stateDir, claim);
  await sleepFn(config.activityDebounceMs);
  if (claimSuperseded(claim, readClaim(stateDir))) return;

  const devices = readActivityDevices(configDir, session);
  if (devices.length === 0) return;

  const herdrOpts = spawnFn ? { spawnFn } : undefined;
  const agents = await listAgents(binPath, herdrOpts);
  const statuses = eligibleStatusMap(agents);
  const previous = lastState?.statuses ?? null;
  const preferences = devicePreferences(devices);
  if (
    previous !== null &&
    sameStatusMap(statuses, previous) &&
    lastState?.preferences === preferences
  ) {
    return;
  }

  const empty = Object.keys(statuses).length === 0;
  if (empty && lastState?.ended === true) return;

  const workspaceLabels = empty ? new Map() : await listWorkspaceLabels(binPath, herdrOpts);
  const rowContext = empty ? {} : await listRowContext(binPath, agents, devices, herdrOpts);
  const pushEvent = empty ? "end" : "update";
  const priority = hasNewlyBlocked(statuses, previous) ? 10 : 5;
  const timestamp = Math.floor(nowFn() / 1000);
  const hostName = shortHostName();

  const pruned = new Set();
  const failures = [];
  let delivered = false;
  for (const device of devices) {
    const { counts, plaintextObject } = buildActivityState({
      agents,
      hostName,
      pinnedPaneIds: device.pinnedPaneIds,
      workspaceLabels,
      rowLayout: device.rowLayout,
      rowHostName: device.rowHostName,
      ...rowContext,
    });
    const content =
      pushEvent === "end"
        ? {
            counts: { working: 0, blocked: 0, done: 0 },
            plaintextObject: { agents: [], host: plaintextObject.host, v: 1 },
          }
        : { counts, plaintextObject };
    const request = {
      event: pushEvent,
      priority,
      timestamp,
      counts: content.counts,
    };
    try {
      const outcome = await deliver(config, device, content.plaintextObject, request, {
        fetchFn,
        sleepFn,
      });
      if (outcome === "ok") delivered = true;
      else pruned.add(device.token);
    } catch (error) {
      failures.push(error.message);
    }
  }
  if (pruned.size > 0) pruneLiveActivity(configDir, pruned);
  if (delivered) {
    writeLastState(stateDir, {
      sent_at_ms: nowFn(),
      statuses,
      preferences,
      ended: pushEvent === "end",
    });
  }
  if (failures.length > 0) throw new Error(failures.join("; "));
}

if (isMainModule(import.meta.url)) {
  runActivityHook().catch((error) => {
    console.error(`activity-hook: ${error.message}`);
    process.exit(1);
  });
}
