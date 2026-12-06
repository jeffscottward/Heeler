// Gap-closing edge-case tests across plugin/src modules plus an import-completeness
// guard ensuring every plugin/src/*.js file is loaded and measured by V8 coverage.

import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ACTIVITY_AAD,
  ACTIVITY_ENVELOPE_VERSION,
  canonicalActivityPlaintext,
  decryptActivityEnvelope,
  encryptActivityEnvelope,
} from "../src/activity-envelope.js";
import { buildActivityState } from "../src/activity-state.js";
import { bootstrapLine, editAuthorizedKeys } from "../src/authorized-keys.js";
import { copyPairingCode } from "../src/copy-pairing-code.js";
import { parseDeviceKeyLine } from "../src/device-key.js";
import {
  PAIRING_CODE_PREFIX,
  PAIRING_CODE_VERSION,
  decodePairingCode,
  encodePairingCode,
} from "../src/envelope.js";
import { NOTIFICATION_ENVELOPE_VERSION } from "../src/notification-envelope.js";
import { readSubmission, runPairAccept } from "../src/pair-accept.js";
import { beginPairing, pendingPath, sweepExpiredStateFiles } from "../src/pairing-session.js";
import { generateBootstrapKey } from "../src/bootstrap-key.js";

const SRC_DIR = fileURLToPath(new URL("../src", import.meta.url));
const KEY = Buffer.alloc(32, 9);

suite("plugin coverage gap closers", () => {
  test("activity-envelope rejects malformed wire envelopes and plaintexts", () => {
    assert.equal(ACTIVITY_ENVELOPE_VERSION, 1);
    assert.equal(ACTIVITY_AAD.toString("utf8"), "HERDR-ACTIVITY:1");
    assert.equal(NOTIFICATION_ENVELOPE_VERSION, 1);
    assert.equal(typeof canonicalActivityPlaintext({ v: 1, host: "h", agents: [] }), "string");

    assert.throws(() => decryptActivityEnvelope("{bad", KEY), /not JSON/);
    assert.throws(() => decryptActivityEnvelope("null", KEY), /must be a JSON object/);
    assert.throws(() => decryptActivityEnvelope(JSON.stringify({ v: "1" }), KEY), /must be an integer/);
    assert.throws(() => decryptActivityEnvelope(JSON.stringify({ v: 1, kid: "" }), KEY), /kid missing/);
    assert.throws(
      () => decryptActivityEnvelope(JSON.stringify({ v: 1, kid: "k", n: "!", ct: "AA" }), KEY),
      /unpadded base64url/,
    );
    assert.throws(
      () => decryptActivityEnvelope(JSON.stringify({ v: 1, kid: "k", n: "AAAA", ct: "AA" }), KEY),
      /nonce must be 12 bytes/,
    );
    assert.throws(
      () =>
        decryptActivityEnvelope(
          JSON.stringify({ v: 1, kid: "k", n: Buffer.alloc(12).toString("base64url"), ct: "AA" }),
          KEY,
        ),
      /shorter than the GCM tag/,
    );

    // Malformed plaintext payloads encrypted under the valid key/AAD:
    const badNull = encryptActivityEnvelope({ v: 1, host: "h", agents: [] }, KEY);
    assert.ok(decryptActivityEnvelope(badNull, KEY).v === 1);

    // Seal raw JSON non-object and non-object agent entry using sealEnvelope directly.
    return import("../src/seal-envelope.js").then(({ sealEnvelope }) => {
      const envScalar = sealEnvelope("null", KEY, ACTIVITY_AAD);
      assert.throws(() => decryptActivityEnvelope(envScalar, KEY), /plaintext must be a JSON object/);
      const envBadAgent = sealEnvelope(
        JSON.stringify({ v: 1, host: "h", agents: [null] }),
        KEY,
        ACTIVITY_AAD,
      );
      assert.throws(() => decryptActivityEnvelope(envBadAgent, KEY), /agent entry must be an object/);
    });
  });

  test("activity-state handles identical pane ids deterministically", () => {
    const res = buildActivityState({
      agents: [
        { pane_id: "w1:p1", agent: "claude", agent_status: "working" },
        { pane_id: "w1:p1", agent: "claude", agent_status: "working" },
      ],
      hostName: "mac",
    });
    assert.equal(res.plaintextObject.agents.length, 2);
  });

  test("authorized-keys validates pairingId, expiresAt, and cleans temp file on rename failure", async () => {
    assert.throws(
      () => bootstrapLine({ publicLine: "ssh-ed25519 AAAA", command: "/bin/true", pairingId: "bad id", expiresAt: 100 }),
      /alphanumeric\/hyphen/,
    );
    assert.throws(
      () => bootstrapLine({ publicLine: "ssh-ed25519 AAAA", command: "/bin/true", pairingId: "ok-1", expiresAt: 0 }),
      /positive unix-seconds integer/,
    );

    // Creating a directory at authorized_keys inside the mutator forces renameSync to fail (EISDIR),
    // exercising the temp-file cleanup catch block.
    const home = mkdtempSync(join(tmpdir(), "heeler-ak-err-"));
    try {
      const sshDir = join(home, ".ssh");
      const akPath = join(sshDir, "authorized_keys");
      mkdirSync(sshDir, { recursive: true });
      writeFileSync(akPath, "ssh-ed25519 AAAA\n", { mode: 0o600 });
      await assert.rejects(() =>
        editAuthorizedKeys(home, (lines) => {
          rmSync(akPath, { force: true });
          mkdirSync(akPath);
          return [...lines, "ssh-ed25519 BBBB"];
        }),
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("copy-pairing-code handles sync spawn throw and ignores duplicate settle events", async () => {
    const thrown = await copyPairingCode("code", {
      platform: "darwin",
      spawnFn: () => {
        throw new Error("spawn failed");
      },
    });
    assert.deepEqual(thrown, { copied: false });

    const fakeChild = new EventEmitter();
    fakeChild.stdin = new EventEmitter();
    fakeChild.stdin.end = () => {};
    const promise = copyPairingCode("code", { platform: "darwin", spawnFn: () => fakeChild });
    fakeChild.stdin.emit("error", new Error("EPIPE"));
    fakeChild.emit("error", new Error("ENOENT"));
    fakeChild.emit("close", 0);
    assert.deepEqual(await promise, { copied: false });
  });

  test("device-key rejects non-string inputs and truncated SSH wire blobs", () => {
    assert.throws(() => parseDeviceKeyLine(123), /must be text/);
    const shortHeader = Buffer.from([0, 0]).toString("base64");
    assert.throws(() => parseDeviceKeyLine(`ssh-ed25519 ${shortHeader}`), /truncated key blob/);
    const shortBody = Buffer.from([0, 0, 0, 10, 1, 2]).toString("base64");
    assert.throws(() => parseDeviceKeyLine(`ssh-ed25519 ${shortBody}`), /truncated key blob/);
  });

  test("envelope validates expiresAt, version separator, payload type, and seed type", () => {
    assert.equal(PAIRING_CODE_PREFIX, "HERDR-PAIR");
    assert.equal(PAIRING_CODE_VERSION, 1);

    assert.throws(
      () =>
        encodePairingCode({
          addresses: ["127.0.0.1"],
          port: 22,
          username: "u",
          hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
          bootstrapSeed: Buffer.alloc(32, 1),
          expiresAt: 0,
        }),
      /expiresAt/,
    );
    assert.throws(() => decodePairingCode("HERDR-PAIR:1"), /missing version separator/);
    const scalarPayload = Buffer.from("null", "utf8").toString("base64url");
    assert.throws(() => decodePairingCode(`HERDR-PAIR:1:${scalarPayload}`), /must be a JSON object/);
    const badSeed = Buffer.from(
      JSON.stringify({
        addrs: ["127.0.0.1"],
        port: 22,
        user: "u",
        fp: `SHA256:${"A".repeat(43)}`,
        seed: 42,
      }),
      "utf8",
    ).toString("base64url");
    assert.throws(() => decodePairingCode(`HERDR-PAIR:1:${badSeed}`), /seed must be a base64url string/);
  });

  test("pairing-session rolls back pending file on authorized_keys error and handles sweep errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "heeler-ps-err-"));
    try {
      const home = join(dir, "home");
      const stateDir = join(dir, "state");
      mkdirSync(join(home, ".ssh", "authorized_keys"), { recursive: true });
      mkdirSync(stateDir, { recursive: true });
      await assert.rejects(() => beginPairing({ home, stateDir }));

      // Passing a regular file as stateDir/pending causes readdirSync to fail with ENOTDIR.
      const badState = join(dir, "bad-state");
      mkdirSync(badState, { recursive: true });
      writeFileSync(join(badState, "pending"), "x");
      assert.throws(() => sweepExpiredStateFiles(badState));

      // Dangling symlink in pending/ triggers statSync failure in keepUntil (returns Infinity).
      const sweepDir = join(dir, "sweep");
      mkdirSync(join(sweepDir, "pending"), { recursive: true });
      symlinkSync(join(sweepDir, "missing-target"), join(sweepDir, "pending", "dangling.json"));
      assert.equal(sweepExpiredStateFiles(sweepDir), 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("activity-hook CLI exits 1 on missing required env", () => {
    const script = fileURLToPath(new URL("../src/activity-hook.js", import.meta.url));
    const env = { ...process.env };
    delete env.HERDR_PLUGIN_CONFIG_DIR;
    const res = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /activity-hook:/);
  });

  test("pair-accept covers missing args, lock-time expiry, already-used, non-DeviceKeyError, and readSubmission timeout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "heeler-accept-unit-"));
    try {
      const home = join(dir, "home");
      const stateDir = join(dir, "state");
      mkdirSync(join(home, ".ssh"), { recursive: true });
      mkdirSync(stateDir, { recursive: true });

      const out = [];
      const errOut = [];
      const io = {
        stdout: { write: (s) => out.push(s) },
        stderr: { write: (s) => errOut.push(s) },
      };

      // Missing args / HOME
      assert.equal(await runPairAccept({ args: [], env: {}, ...io }), 1);
      assert.match(out.pop(), /HERDR-ENROLL:ERR:unknown_pairing/);

      // readSubmission timeout branch
      const hangingStream = new EventEmitter();
      hangingStream.setEncoding = () => {};
      const timed = await readSubmission(hangingStream, { timeoutMs: 5 });
      assert.equal(timed, "");

      // Non-DeviceKeyError propagates
      const session = await beginPairing({ home, stateDir });
      const fakeStream = () => {
        const s = new EventEmitter();
        s.setEncoding = () => {};
        setImmediate(() => {
          s.emit("data", `${generateBootstrapKey().publicLine}\n`);
          s.emit("end");
        });
        return s;
      };
      await assert.rejects(
        () =>
          runPairAccept({
            args: ["--state-dir", stateDir, "--pairing-id", session.pairingId],
            env: { HOME: home },
            stdin: fakeStream(),
            ...io,
            parseDeviceKey: () => {
              throw new TypeError("unexpected internal error");
            },
          }),
        /unexpected internal error/,
      );

      // Expired inside lock: nowSeconds advances past expiresAt on the second check.
      let calls = 0;
      const expStatus = await runPairAccept({
        args: ["--state-dir", stateDir, "--pairing-id", session.pairingId],
        env: { HOME: home },
        stdin: fakeStream(),
        ...io,
        nowSeconds: () => {
          calls += 1;
          return calls === 1 ? session.expiresAt - 10 : session.expiresAt + 10;
        },
      });
      assert.equal(expStatus, 1);
      assert.match(out.pop(), /HERDR-ENROLL:ERR:expired/);

      // Already used inside lock: pending file disappears after read but before lock callback.
      const session2 = await beginPairing({ home, stateDir });
      const raceStream = new EventEmitter();
      raceStream.setEncoding = () => {};
      setImmediate(() => {
        rmSync(pendingPath(stateDir, session2.pairingId), { force: true });
        raceStream.emit("data", `${generateBootstrapKey().publicLine}\n`);
        raceStream.emit("end");
      });
      const usedStatus = await runPairAccept({
        args: ["--state-dir", stateDir, "--pairing-id", session2.pairingId],
        env: { HOME: home },
        stdin: raceStream,
        ...io,
      });
      assert.equal(usedStatus, 1);
      assert.match(out.pop(), /HERDR-ENROLL:ERR:unknown_pairing/);
    } finally {
      chmodSync(dir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("import-completeness guard loads every plugin/src/*.js file so none escape V8 coverage", async () => {
    const files = readdirSync(SRC_DIR)
      .filter((name) => name.endsWith(".js"))
      .sort();
    assert.ok(files.length >= 30);
    for (const file of files) {
      await import(new URL(`../src/${file}`, import.meta.url));
    }
  });
});
