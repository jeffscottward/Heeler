// State persistence, debounce claim coordination, and herdr CLI inventory
// queries for the Live Activity hook.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ELIGIBLE_STATUSES } from "./activity-state.js";
import { optionalText } from "./display-text.js";
import { runHerdr, writeAtomic } from "./hook-runtime.js";

export function activityDir(stateDir) {
  return join(stateDir, "activity");
}

export function lastStatePath(stateDir) {
  return join(activityDir(stateDir), "last-state.json");
}
export function claimPath(stateDir) {
  return join(activityDir(stateDir), "claim.json");
}

export function readLastState(stateDir) {
  try {
    const parsed = JSON.parse(readFileSync(lastStatePath(stateDir), "utf8"));
    return typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {
    return null;
  }
}

export function writeLastState(stateDir, state) {
  mkdirSync(activityDir(stateDir), { recursive: true });
  writeAtomic(lastStatePath(stateDir), JSON.stringify(state));
}

export function writeClaim(stateDir, claim) {
  mkdirSync(activityDir(stateDir), { recursive: true });
  writeAtomic(claimPath(stateDir), JSON.stringify(claim));
}

export function readClaim(stateDir) {
  try {
    return JSON.parse(readFileSync(claimPath(stateDir), "utf8"));
  } catch {
    return null;
  }
}

export function claimSuperseded(ours, latest) {
  if (latest === null || typeof latest !== "object") return false;
  if (typeof latest.claimed_at_ms !== "number") return false;
  if (latest.claimed_at_ms > ours.claimed_at_ms) return true;
  if (latest.claimed_at_ms === ours.claimed_at_ms && latest.pid !== ours.pid) return true;
  return false;
}

export async function listAgents(binPath, options) {
  const result = await runHerdr(binPath, ["agent", "list"], options);
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    parsed = null;
  }
  if (result.code !== 0) {
    throw new Error(
      `agent list failed (exit ${result.code}): ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  const agents = parsed?.result?.agents;
  if (!Array.isArray(agents)) {
    throw new Error("agent list returned no agents array");
  }
  return agents;
}

/**
 * Resolve all workspace labels once per update. Labels are presentation-only,
 * so a Host that cannot answer still sends kind-only identities.
 */
export async function listWorkspaceLabels(binPath, options) {
  try {
    const result = await runHerdr(binPath, ["workspace", "list"], options);
    if (result.code !== 0) return new Map();
    const workspaces = JSON.parse(result.stdout)?.result?.workspaces;
    if (!Array.isArray(workspaces)) return new Map();
    const labels = new Map();
    for (const workspace of workspaces) {
      const id = optionalText(workspace?.workspace_id);
      const label = optionalText(workspace?.label);
      if (id !== null && label !== null) labels.set(id, label);
    }
    return labels;
  } catch {
    return new Map();
  }
}

/** Read presentation context once per workspace, only for configured fields. */
export async function listRowContext(binPath, agents, devices, options) {
  const tokens = new Set(
    devices.flatMap(
      (device) => device.rowLayout?.rows.flatMap((row) => row.map((field) => field.token)) ?? [],
    ),
  );
  const tabs = new Map();
  const panes = new Map();
  const workspaces = new Set(
    agents
      .filter(
        (agent) =>
          typeof agent?.agent_status === "string" &&
          ELIGIBLE_STATUSES.has(agent.agent_status.toLowerCase()),
      )
      .map((agent) => optionalText(agent.workspace_id))
      .filter(Boolean),
  );
  for (const workspace of workspaces) {
    for (const kind of ["tab", "pane"]) {
      if (!tokens.has(kind)) continue;
      try {
        const result = await runHerdr(binPath, [kind, "list", "--workspace", workspace], options);
        if (result.code !== 0) continue;
        const entries = JSON.parse(result.stdout)?.result?.[`${kind}s`];
        if (!Array.isArray(entries)) continue;
        const matching = entries.filter((entry) => entry?.workspace_id === workspace);
        const unique = [...new Map(matching.map((entry) => [entry[`${kind}_id`], entry])).values()];
        unique.forEach((entry, index) => {
          if (kind === "tab") {
            tabs.set(entry.tab_id, { ...entry, position: index + 1, count: unique.length });
          } else {
            panes.set(entry.pane_id, entry);
          }
        });
      } catch {
        // Missing context suppresses only that field, never the activity.
      }
    }
  }
  return { tabs, panes };
}

export function devicePreferences(devices) {
  return createHash("sha256")
    .update(
      JSON.stringify(
        devices
          .map((device) => ({
            token: device.token,
            env: device.env,
            pins: device.pinnedPaneIds,
            layout: device.rowLayout,
            host: device.rowHostName,
          }))
          .sort((left, right) => left.token.localeCompare(right.token)),
      ),
    )
    .digest("hex");
}
