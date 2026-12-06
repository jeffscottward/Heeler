// Enrollment accept entrypoint (ADR 0007).
//
// Runs as the sshd forced command behind a Bootstrap Key's restricted
// authorized_keys line: the app connects with the Bootstrap Key and writes
// its Device Key public line to stdin. On success the Device Key is appended
// atomically and the bootstrap line self-revokes (single use). Invalid
// submissions consume nothing, so the app may retry within the TTL.
//
// stdout speaks a one-line protocol the app parses:
//   HERDR-ENROLL:OK:<SHA256:fingerprint>
//   HERDR-ENROLL:ERR:<unknown_pairing|expired|invalid_key|no_input>
// Human-readable detail goes to stderr.

import { existsSync, readFileSync, rmSync } from "node:fs";
import { parseArgs } from "node:util";

import { editAuthorizedKeys, keyBlobOf, parseBootstrapLine } from "./authorized-keys.js";
import { DeviceKeyError, parseDeviceKeyLine } from "./device-key.js";
import { isMainModule } from "./hook-runtime.js";
import { endPairing, pendingPath, recordEnrollment } from "./pairing-session.js";

const MAX_INPUT_BYTES = 4096;
const INPUT_TIMEOUT_MS = 30_000;

/** Read stdin until the first newline, EOF, a size cap, or a timeout. */
export function readSubmission(stream, { timeoutMs = INPUT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let data = "";
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(data.split("\n")[0]);
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      data += chunk;
      if (data.includes("\n") || data.length >= MAX_INPUT_BYTES) {
        finish();
      }
    });
    stream.on("end", finish);
    stream.on("error", finish);
  });
}

export async function runPairAccept({
  args = process.argv.slice(2),
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  nowSeconds = () => Math.floor(Date.now() / 1000),
  timeoutMs = INPUT_TIMEOUT_MS,
  parseDeviceKey = parseDeviceKeyLine,
} = {}) {
  function ok(fingerprint) {
    stdout.write(`HERDR-ENROLL:OK:${fingerprint}\n`);
    return 0;
  }

  function err(code, detail) {
    stdout.write(`HERDR-ENROLL:ERR:${code}\n`);
    stderr.write(`${detail}\n`);
    return 1;
  }

  const { values } = parseArgs({
    args,
    options: {
      "state-dir": { type: "string" },
      "pairing-id": { type: "string" },
    },
  });
  const stateDir = values["state-dir"];
  const pairingId = values["pairing-id"];
  const home = env.HOME;
  if (!stateDir || !pairingId || !home) {
    return err("unknown_pairing", "pair-accept requires --state-dir, --pairing-id, and HOME");
  }

  let pending = null;
  try {
    pending = JSON.parse(readFileSync(pendingPath(stateDir, pairingId), "utf8"));
  } catch {
    await endPairing({ home, stateDir, pairingId });
    return err("unknown_pairing", `no pending pairing ${pairingId}`);
  }

  if (nowSeconds() > pending.expiresAt) {
    await endPairing({ home, stateDir, pairingId });
    return err("expired", `pairing ${pairingId} expired; regenerate the Pairing Code`);
  }

  const submission = await readSubmission(stdin, { timeoutMs });
  if (submission.trim().length === 0) {
    return err("no_input", "expected a Device Key public line on stdin");
  }

  let deviceKey;
  try {
    deviceKey = parseDeviceKey(submission);
  } catch (error) {
    if (error instanceof DeviceKeyError) {
      return err("invalid_key", `rejected Device Key line: ${error.message}`);
    }
    throw error;
  }

  let alreadyUsed = false;
  let expired = false;
  await editAuthorizedKeys(home, (lines) => {
    if (!existsSync(pendingPath(stateDir, pairingId))) {
      alreadyUsed = true;
      return null;
    }
    const kept = lines.filter((line) => parseBootstrapLine(line)?.pairingId !== pairingId);
    rmSync(pendingPath(stateDir, pairingId), { force: true });
    if (nowSeconds() > pending.expiresAt) {
      expired = true;
      return kept;
    }
    if (!kept.some((line) => keyBlobOf(line) === keyBlobOf(deviceKey.line))) {
      kept.push(deviceKey.line);
    }
    recordEnrollment({
      stateDir,
      pairingId,
      expiresAt: pending.expiresAt,
      fingerprint: deviceKey.fingerprint,
      line: deviceKey.line,
    });
    return kept;
  });
  if (alreadyUsed) {
    return err("unknown_pairing", `pairing ${pairingId} was already used`);
  }
  if (expired) {
    return err("expired", `pairing ${pairingId} expired; regenerate the Pairing Code`);
  }

  return ok(deviceKey.fingerprint);
}

if (isMainModule(import.meta.url)) {
  process.exit(await runPairAccept());
}
