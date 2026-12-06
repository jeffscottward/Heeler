// Headless unit tests for pair-popup rendering, interactive flow, and CLI wiring.

import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  formatChecklist,
  formatEnrolled,
  formatExpired,
  formatFatal,
  formatPairingCode,
  formatRevoked,
  formatRevokeFailed,
  createPopupRenderer,
} from "../src/pair-popup-render.js";
import { runPairPopup } from "../src/pair-popup-flow.js";
import { createTerminalKeyIO, main as popupMain } from "../src/pair-popup.js";
import { createSelection } from "../src/select-list.js";

const POPUP_SCRIPT = fileURLToPath(new URL("../src/pair-popup.js", import.meta.url));
const SEED = Buffer.alloc(32, 7);
const FP = `SHA256:${"A".repeat(43)}`;

function makeStdout(rows = 40, isTTY = true) {
  const chunks = [];
  return {
    isTTY,
    rows,
    chunks,
    write(chunk) {
      chunks.push(String(chunk));
      return true;
    },
    last() {
      return chunks[chunks.length - 1] ?? "";
    },
  };
}

function makeFakeDeps(overrides = {}) {
  const stdout = makeStdout();
  const stderr = makeStdout(40, true);
  const stdin = { isTTY: true };
  let keyHandler = null;
  let exitCode = null;
  const exitListeners = [];
  const signals = new Map();
  const timeouts = new Map();
  const intervals = new Map();
  let nextTimerId = 1;
  const endedPairings = [];
  const swept = { bootstrap: 0, state: 0 };

  const proc = {
    stdin,
    stdout,
    stderr,
    env: { HERDR_PLUGIN_STATE_DIR: "/tmp/state", HERDR_PLUGIN_CONFIG_DIR: "/tmp/cfg" },
    exitCode: null,
    exit: (code) => {
      exitCode = code;
    },
    on: (ev, fn) => {
      if (ev === "exit") exitListeners.push(fn);
      else signals.set(ev, fn);
    },
  };
  const timers = {
    setTimeout: (fn) => {
      const id = nextTimerId++;
      timeouts.set(id, fn);
      return id;
    },
    clearTimeout: (id) => {
      timeouts.delete(id);
    },
    setInterval: (fn) => {
      const id = nextTimerId++;
      intervals.set(id, fn);
      return id;
    },
    clearInterval: (id) => {
      intervals.delete(id);
    },
  };

  const deps = {
    proc,
    timers,
    homedir: () => "/tmp/home",
    userInfo: () => ({ username: "alice" }),
    readKeys: (fn) => {
      keyHandler = fn;
    },
    waitForAnyKey: async () => {},
    qrToString: async () => "QR1\nQR2\n",
    readPairingConfig: () => ({ sshPort: 22, warning: null }),
    readHostKeyFingerprint: () => ({ fingerprint: FP }),
    candidateAddresses: () => [
      { address: "192.168.1.10", interfaceName: "en0", family: "IPv4", preChecked: true },
      { address: "100.64.0.5", interfaceName: "utun0", family: "IPv4", preChecked: true },
    ],
    sweepExpiredBootstrapLines: async () => {
      swept.bootstrap += 1;
    },
    sweepExpiredStateFiles: () => {
      swept.state += 1;
    },
    detectTailscaleSSH: () => ({ enabled: false, addresses: [] }),
    beginPairing: async () => ({
      pairingId: "pair-1",
      seed: SEED,
      expiresAt: 1_800_000_000,
    }),
    endPairing: async (arg) => {
      endedPairings.push(arg);
    },
    expirePairing: async () => null,
    readEnrollment: () => null,
    removeKeyLine: async () => true,
    copyPairingCode: async () => ({ copied: true }),
    ...overrides,
  };

  return {
    deps,
    proc,
    stdout,
    stderr,
    signals,
    exitListeners,
    timeouts,
    intervals,
    endedPairings,
    swept,
    press: (key) => keyHandler(key),
    getExitCode: () => exitCode,
    getProcessExitCode: () => proc.exitCode,
  };
}

suite("pair-popup-render", () => {
  test("formats fatal, checklist, expired, enrolled, revoked, and revoke-failed views", async () => {
    assert.match(formatFatal("boom"), /boom/);

    const state = createSelection([
      { address: "100.64.0.5", interfaceName: "utun0", family: "IPv4", preChecked: true },
      { address: "192.168.1.5", interfaceName: "en0", family: "IPv4", preChecked: false },
    ]);
    const checklist = formatChecklist(
      state,
      {
        sshPort: 22,
        warning: "Invalid ssh_port.",
        tailscale: { enabled: true, addresses: ["100.64.0.5"] },
      },
      "Select at least one address.",
    );
    assert.match(checklist, /Pair a Heeler device/);
    assert.match(checklist, /Invalid ssh_port/);
    assert.match(checklist, /Tailscale SSH/);
    assert.match(checklist, /Select at least one address/);

    const payload = {
      addresses: ["192.168.1.5"],
      port: 22,
      username: "alice",
      hostKeyFingerprint: FP,
      bootstrapSeed: SEED,
      expiresAt: 1_800_000_000,
    };
    const qrNormal = await formatPairingCode(payload, {
      rows: 3,
      qrToString: async () => "ROW1\nROW2\nROW3\n",
    });
    assert.equal(qrNormal.output.split("\n").length, 3);

    const qrCopied = await formatPairingCode(payload, {
      copied: true,
      printedCode: qrNormal.code,
      qrToString: async () => "ROW1\n",
    });
    assert.match(qrCopied.output, /copied/);
    assert.ok(qrCopied.output.endsWith(`\n${qrNormal.code}`));

    assert.match(formatExpired(), /Pairing Code expired/);
    assert.match(formatEnrolled({ fingerprint: FP, line: "ssh-ed25519 AAAA iPhone" }), /iPhone/);
    assert.match(formatEnrolled({ fingerprint: FP, line: "ssh-ed25519 AAAA" }), /\(no label\)/);
    assert.match(formatRevoked({ fingerprint: FP }), /Device Key revoked/);
    assert.match(formatRevokeFailed("disk full"), /disk full/);

    const stdout = makeStdout();
    const renderer = createPopupRenderer({ stdout, qrToString: async () => "QR\n" });
    renderer.paintFatal("bad");
    renderer.renderChecklist(state, { sshPort: 22, tailscale: { enabled: false, addresses: [] } });
    await renderer.renderPairingCode(payload);
    renderer.renderExpired();
    renderer.renderEnrolled({ fingerprint: FP, line: "ssh-ed25519 AAAA dev" });
    renderer.renderRevoked({ fingerprint: FP });
    renderer.renderRevokeFailed("oops");
    assert.equal(stdout.chunks.length, 7);
  });
});

suite("pair-popup-flow", () => {
  test("rejects non-TTY execution cleanly", async () => {
    const harness = makeFakeDeps({ stdout: makeStdout(40, false) });
    await runPairPopup(harness.deps);
    assert.equal(harness.getProcessExitCode(), 1);
    assert.match(harness.stderr.last(), /terminal pane/);
  });

  test("holds fatal screens for missing state dir, missing host key, and missing addresses", async () => {
    for (const overrides of [
      { env: {} },
      { readHostKeyFingerprint: () => null },
      { candidateAddresses: () => [] },
    ]) {
      const harness = makeFakeDeps(overrides);
      await runPairPopup(harness.deps);
      assert.equal(harness.getExitCode(), 1);
      assert.ok(harness.stdout.chunks.some((c) => c.includes("Pairing cannot start")));
      harness.exitListeners.forEach((fn) => fn());
    }
  });

  test("navigates checklist, probes tailscale SSH, copies code, and closes cleanly", async () => {
    const harness = makeFakeDeps({
      detectTailscaleSSH: () => ({ enabled: true, addresses: ["100.64.0.5"] }),
    });
    await runPairPopup(harness.deps);
    assert.deepEqual(harness.swept, { bootstrap: 1, state: 1 });

    // Exercise navigation keys, empty-selection warning, and ignored default key.
    harness.press({ name: "down" });
    harness.press({ name: "j" });
    harness.press({ name: "up" });
    harness.press({ name: "k" });
    harness.press({ name: "x" });
    harness.press({ name: "a" }); // deselect all
    harness.press({ name: "return" }); // warning: select at least one
    assert.match(harness.stdout.last(), /Select at least one address/);
    harness.press({ name: "space" }); // select one
    harness.press({ name: "return" }); // enter QR phase
    await new Promise((r) => setImmediate(r));

    // Copy succeeds and schedules reset timer.
    harness.press({ name: "c" });
    await new Promise((r) => setImmediate(r));
    assert.match(harness.stdout.last(), /copied/);
    // Second copy clears prior reset timer; run timer to reset back to normal QR.
    harness.press({ name: "c" });
    await new Promise((r) => setImmediate(r));
    const timerIds = [...harness.timeouts.keys()];
    const copiedTimerId = timerIds[timerIds.length - 1];
    harness.timeouts.get(copiedTimerId)();
    await new Promise((r) => setImmediate(r));
    // Third copy leaves copiedTimer active so close() exercises clearTimers() on copiedTimer.
    harness.press({ name: "c" });
    await new Promise((r) => setImmediate(r));

    // Any non-copy key closes and ends the pairing session.
    harness.press({ name: "x" });
    await new Promise((r) => setImmediate(r));
    assert.equal(harness.getExitCode(), 0);
    assert.equal(harness.endedPairings.length, 1);
    // Repeated keypress after closing is a no-op.
    harness.press({ name: "q" });
  });

  test("prints pairing code inline when copy fails and handles signals", async () => {
    const harness = makeFakeDeps({
      copyPairingCode: async () => ({ copied: false }),
      candidateAddresses: () => [
        { address: "192.168.1.10", interfaceName: "en0", family: "IPv4", preChecked: true },
      ],
    });
    await runPairPopup(harness.deps);
    harness.press({ name: "return" });
    await new Promise((r) => setImmediate(r));
    harness.press({ name: "c" });
    await new Promise((r) => setImmediate(r));
    assert.match(harness.stdout.last(), /HERDR-PAIR:1:/);

    harness.signals.get("SIGTERM")();
    await new Promise((r) => setImmediate(r));
    assert.equal(harness.getExitCode(), 0);
    // Second close via signal is idempotent.
    harness.signals.get("SIGINT")();
  });

  test("polls enrollment, handles revoke success and revoke failure", async () => {
    const record = { fingerprint: FP, line: "ssh-ed25519 AAAA iPhone" };
    let pollCount = 0;
    let shouldFailRevoke = false;
    const harness = makeFakeDeps({
      readEnrollment: () => (++pollCount >= 2 ? record : null),
      removeKeyLine: async () => {
        if (shouldFailRevoke) throw new Error("permission denied");
      },
    });
    await runPairPopup(harness.deps);
    harness.press({ name: "return" });
    await new Promise((r) => setImmediate(r));

    const pollFn = [...harness.intervals.values()][0];
    pollFn(); // returns null
    pollFn(); // returns record -> enters enrolled
    assert.match(harness.stdout.last(), /Device paired/);

    // Press r to revoke successfully.
    harness.press({ name: "r" });
    await new Promise((r) => setImmediate(r));
    assert.match(harness.stdout.last(), /Device Key revoked/);
    harness.press({ name: "space" });
    await new Promise((r) => setImmediate(r));
    assert.equal(harness.getExitCode(), 0);

    // Revoke failure path.
    shouldFailRevoke = true;
    pollCount = 1;
    const harness2 = makeFakeDeps({
      readEnrollment: () => record,
      removeKeyLine: async () => {
        throw new Error("permission denied");
      },
    });
    await runPairPopup(harness2.deps);
    harness2.press({ name: "return" });
    await new Promise((r) => setImmediate(r));
    [...harness2.intervals.values()][0]();
    harness2.press({ name: "r" });
    await new Promise((r) => setImmediate(r));
    assert.match(harness2.stdout.last(), /permission denied/);
    harness2.press({ name: "q" });
    await new Promise((r) => setImmediate(r));
    assert.equal(harness2.getExitCode(), 0);
  });

  test("handles enrolled non-revoke close, expiry regeneration, racing enrollment on expiry, and start failure", async () => {
    const record = { fingerprint: FP, line: "ssh-ed25519 AAAA iPhone" };

    // 1. Enrolled -> non-r key closes.
    const h1 = makeFakeDeps({ readEnrollment: () => record });
    await runPairPopup(h1.deps);
    h1.press({ name: "return" });
    await new Promise((r) => setImmediate(r));
    [...h1.intervals.values()][0]();
    h1.press({ name: "x" });
    await new Promise((r) => setImmediate(r));
    assert.equal(h1.getExitCode(), 0);

    // 2. Expiry -> expired screen -> Enter regenerates -> expiry again -> other key closes.
    let expireRes = null;
    const h2 = makeFakeDeps({ expirePairing: async () => expireRes });
    await runPairPopup(h2.deps);
    h2.press({ name: "return" });
    await new Promise((r) => setImmediate(r));
    // Trigger expiry timer.
    [...h2.timeouts.values()][0]();
    // Keypress while expiring is ignored.
    h2.press({ name: "q" });
    await new Promise((r) => setImmediate(r));
    assert.match(h2.stdout.last(), /Pairing Code expired/);
    // Enter starts a fresh ceremony.
    h2.press({ name: "return" });
    await new Promise((r) => setImmediate(r));
    // Trigger expiry again, then close with non-enter key.
    [...h2.timeouts.values()][0]();
    await new Promise((r) => setImmediate(r));
    h2.press({ name: "x" });
    await new Promise((r) => setImmediate(r));
    assert.equal(h2.getExitCode(), 0);

    // 3. Racing enrollment discovered inside expirePairing.
    const h3 = makeFakeDeps({ expirePairing: async () => record });
    await runPairPopup(h3.deps);
    h3.press({ name: "return" });
    await new Promise((r) => setImmediate(r));
    [...h3.timeouts.values()][0]();
    await new Promise((r) => setImmediate(r));
    assert.match(h3.stdout.last(), /Device paired/);

    // 4. beginPairing failure enters fatal phase and closes with exit 1 on keypress.
    const h4 = makeFakeDeps({
      beginPairing: async () => {
        throw new Error("ssh dir locked");
      },
    });
    await runPairPopup(h4.deps);
    h4.press({ name: "return" });
    await new Promise((r) => setImmediate(r));
    assert.match(h4.stdout.last(), /ssh dir locked/);
    h4.press({ name: "space" });
    await new Promise((r) => setImmediate(r));
    assert.equal(h4.getExitCode(), 1);
  });

  test("pair-popup.js CLI wiring and non-TTY subprocess invocation", async () => {
    const fakeStdin = new EventEmitter();
    fakeStdin.setRawMode = () => {};
    fakeStdin.resume = () => {};
    const keyIO = createTerminalKeyIO(fakeStdin);

    const waitPromise = keyIO.waitForAnyKey();
    fakeStdin.emit("keypress", "x", { name: "x" });
    await waitPromise;

    const seen = [];
    keyIO.readKeys((k) => seen.push(k));
    fakeStdin.emit("keypress", "a", { name: "a" });
    fakeStdin.emit("keypress", "b", undefined);
    assert.deepEqual(seen, [{ name: "a" }, {}]);

    // main() with non-TTY stdout exits cleanly with code 1.
    const fakeProc = {
      stdin: fakeStdin,
      stdout: makeStdout(24, false),
      stderr: makeStdout(24, false),
      env: {},
      exitCode: 0,
    };
    await popupMain({ proc: fakeProc, stdin: fakeStdin });
    assert.equal(fakeProc.exitCode, 1);

    // Real subprocess without a TTY exits 1.
    const sub = spawnSync(process.execPath, [POPUP_SCRIPT], { encoding: "utf8" });
    assert.equal(sub.status, 1);
    assert.match(sub.stderr, /terminal pane/);
  });
});
