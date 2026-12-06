// Shared runtime primitives for herdr plugin CLI entrypoints and event hooks.

import { spawn } from "node:child_process";
import { realpathSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { optionalText } from "./display-text.js";

export const SEND_ATTEMPTS = 3;
export const REQUEST_TIMEOUT_MS = 10_000;
export const KEY_BYTES = 32;
export const APNS_ENVIRONMENTS = new Set(["production", "sandbox"]);

/**
 * Symlink-safe check for whether an ES module is the active CLI entrypoint.
 *
 * @param {string} metaUrl `import.meta.url` of the caller
 * @param {string | undefined} [argv1] defaults to `process.argv[1]`
 * @returns {boolean}
 */
export function isMainModule(metaUrl, argv1 = process.argv[1]) {
  if (typeof argv1 !== "string" || argv1.length === 0) {
    return false;
  }
  try {
    return pathToFileURL(realpathSync(argv1)).href === metaUrl;
  } catch {
    return pathToFileURL(resolve(argv1)).href === metaUrl;
  }
}

/**
 * Require a non-empty environment variable injected by herdr for event hooks.
 *
 * @param {string} name
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function requireEnv(name, env = process.env) {
  const value = env[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${name} is not set; this script must run as a herdr event hook`);
  }
  return value;
}

/**
 * Parse HERDR_PLUGIN_EVENT_JSON leniently: require pane id and status only.
 * Optional fields (`agent`, `workspace_id`, `title`) are passed through when
 * present as non-empty strings.
 *
 * @param {string} raw
 */
export function parseStatusEvent(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("HERDR_PLUGIN_EVENT_JSON is not JSON");
  }
  const data = parsed?.data;
  const paneId = data?.pane_id;
  const status = data?.agent_status;
  if (typeof paneId !== "string" || paneId.length === 0) {
    throw new Error("event data.pane_id missing");
  }
  if (typeof status !== "string" || status.length === 0) {
    throw new Error("event data.agent_status missing");
  }
  return {
    paneId,
    status: status.toLowerCase(),
    agentKind: optionalText(data.agent),
    workspaceId: optionalText(data.workspace_id),
    title: optionalText(data.title),
  };
}

/** Write a file atomically via a per-PID sibling temp file and rename. */
export function writeAtomic(path, contents) {
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, contents);
  renameSync(temp, path);
}

/**
 * Execute a herdr CLI subcommand and collect its exit code, stdout, and stderr.
 *
 * @param {string} binPath
 * @param {string[]} args
 * @param {{spawnFn?: typeof spawn}} [options]
 * @returns {Promise<{code: number | null, stdout: string, stderr: string}>}
 */
export function runHerdr(binPath, args, { spawnFn = spawn } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawnFn(binPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

/** Return true when a 413 body carries the relay's JSON `{ error: string }` shape. */
export function isRelayOrigin413(detail) {
  try {
    const parsed = JSON.parse(detail);
    return typeof parsed?.error === "string";
  } catch {
    return false;
  }
}

/**
 * POST one push to the Push Relay, retrying transient failures (network errors,
 * 429, 5xx) up to SEND_ATTEMPTS. Returns `"ok"`, `"pruned"` (APNs 410), or
 * `"too_large"` (when `handleRelayOrigin413` is enabled and the relay returns
 * a JSON 413). Conclusive non-retryable failures throw.
 */
export async function postRelayPush({
  relayUrl,
  body,
  tokenForLog,
  retryDelayMs,
  handleRelayOrigin413 = false,
  fetchFn = fetch,
  sleepFn = sleep,
}) {
  const payload = JSON.stringify(body);
  let lastFailure = "";
  for (let attempt = 1; attempt <= SEND_ATTEMPTS; attempt += 1) {
    if (attempt > 1) await sleepFn(retryDelayMs);
    let response;
    try {
      response = await fetchFn(`${relayUrl}/push`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastFailure = `relay unreachable: ${error.message}`;
      continue;
    }
    if (response.ok) return "ok";
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    if (response.status === 410) return "pruned";
    if (handleRelayOrigin413 && response.status === 413 && isRelayOrigin413(detail)) {
      return "too_large";
    }
    lastFailure = `relay answered ${response.status}: ${detail}`;
    if (response.status !== 429 && response.status < 500) break;
  }
  throw new Error(`push for token ${tokenForLog.slice(0, 8)}… failed: ${lastFailure}`);
}
