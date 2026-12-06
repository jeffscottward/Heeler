// Interactive pairing popup flow and ceremony state machine (ADR 0007).

import os from "node:os";

import { candidateAddresses as defaultCandidateAddresses } from "./addresses.js";
import {
  removeKeyLine as defaultRemoveKeyLine,
  sweepExpiredBootstrapLines as defaultSweepExpiredBootstrapLines,
} from "./authorized-keys.js";
import { copyPairingCode as defaultCopyPairingCode } from "./copy-pairing-code.js";
import { readHostKeyFingerprint as defaultReadHostKeyFingerprint } from "./host-key.js";
import {
  MISSING_ADDRESS,
  MISSING_HOST_KEY,
  MISSING_STATE_DIR,
  pairingStartFailed,
} from "./pair-fatal.js";
import { dispatchPopupKey } from "./pair-popup-keys.js";
import { HIDE_CURSOR, SHOW_CURSOR, createPopupRenderer } from "./pair-popup-render.js";
import { readPairingConfig as defaultReadPairingConfig } from "./pairing-config.js";
import {
  PAIRING_TTL_SECONDS,
  beginPairing as defaultBeginPairing,
  endPairing as defaultEndPairing,
  expirePairing as defaultExpirePairing,
  readEnrollment as defaultReadEnrollment,
  sweepExpiredStateFiles as defaultSweepExpiredStateFiles,
} from "./pairing-session.js";
import { createSelection } from "./select-list.js";
import {
  detectTailscaleSSH as defaultDetectTailscaleSSH,
  mayBeTailscaleAddress,
} from "./tailscale-ssh.js";

export const ENROLL_POLL_MS = 400;
export const COPIED_RESET_MS = 1500;

export async function runPairPopup({
  proc = process,
  timers = globalThis,
  stdin = proc.stdin,
  stdout = proc.stdout,
  stderr = proc.stderr,
  env = proc.env,
  homedir = os.homedir,
  userInfo = os.userInfo,
  readKeys,
  waitForAnyKey,
  qrToString,
  readPairingConfig = defaultReadPairingConfig,
  readHostKeyFingerprint = defaultReadHostKeyFingerprint,
  candidateAddresses = defaultCandidateAddresses,
  sweepExpiredBootstrapLines = defaultSweepExpiredBootstrapLines,
  sweepExpiredStateFiles = defaultSweepExpiredStateFiles,
  detectTailscaleSSH = defaultDetectTailscaleSSH,
  beginPairing = defaultBeginPairing,
  endPairing = defaultEndPairing,
  expirePairing = defaultExpirePairing,
  readEnrollment = defaultReadEnrollment,
  removeKeyLine = defaultRemoveKeyLine,
  copyPairingCode = defaultCopyPairingCode,
  ttlMs = PAIRING_TTL_SECONDS * 1000,
  enrollPollMs = ENROLL_POLL_MS,
  copiedResetMs = COPIED_RESET_MS,
} = {}) {
  if (!stdout.isTTY || !stdin.isTTY) {
    stderr.write("pair-popup must run inside a terminal pane\n");
    proc.exitCode = 1;
    return;
  }

  const renderer = createPopupRenderer({ stdout, qrToString });
  stdout.write(HIDE_CURSOR);
  proc.on("exit", () => stdout.write(SHOW_CURSOR));

  async function holdFatal(message) {
    renderer.paintFatal(message);
    await waitForAnyKey();
    proc.exit(1);
  }

  const stateDir = env.HERDR_PLUGIN_STATE_DIR;
  if (!stateDir) {
    await holdFatal(MISSING_STATE_DIR);
    return;
  }
  const home = homedir();
  const configDir = env.HERDR_PLUGIN_CONFIG_DIR;
  let checklistConfig = {
    ...readPairingConfig(configDir),
    tailscale: { enabled: false, addresses: [] },
  };
  const currentConfig = () => {
    checklistConfig = {
      ...readPairingConfig(configDir),
      tailscale: checklistConfig.tailscale,
    };
    return checklistConfig;
  };

  const hostKey = readHostKeyFingerprint();
  if (hostKey === null) {
    await holdFatal(MISSING_HOST_KEY);
    return;
  }
  const candidates = candidateAddresses();
  if (candidates.length === 0) {
    await holdFatal(MISSING_ADDRESS);
    return;
  }

  await sweepExpiredBootstrapLines(home);
  sweepExpiredStateFiles(stateDir);

  let state = createSelection(candidates);
  let phase = "select";
  let confirmedAddresses = null;
  let session = null;
  let expiryTimer = null;
  let enrollWatch = null;
  let enrolled = null;
  let closing = false;
  let displayedCode = null;
  let lastPayload = null;
  let copiedTimer = null;

  function clearTimers() {
    if (copiedTimer !== null) {
      timers.clearTimeout(copiedTimer);
      copiedTimer = null;
    }
    if (expiryTimer !== null) {
      timers.clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    if (enrollWatch !== null) {
      timers.clearInterval(enrollWatch);
      enrollWatch = null;
    }
  }

  async function cleanup() {
    clearTimers();
    if (session !== null) {
      const { pairingId } = session;
      session = null;
      await endPairing({ home, stateDir, pairingId });
    }
  }

  async function close(code) {
    if (closing) return;
    closing = true;
    try {
      await cleanup();
    } finally {
      proc.exit(code);
    }
  }

  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) {
    proc.on(signal, () => void close(0));
  }

  function enterEnrolled(record) {
    enrolled = record;
    clearTimers();
    phase = "enrolled";
    renderer.renderEnrolled(record);
  }

  function onEnrollmentPoll(pairingId) {
    if (closing || phase !== "qr") return;
    const record = readEnrollment(stateDir, pairingId);
    if (record !== null) enterEnrolled(record);
  }

  async function expireCeremony(pairingId) {
    phase = "expiring";
    if (enrollWatch !== null) {
      timers.clearInterval(enrollWatch);
      enrollWatch = null;
    }
    const record = await expirePairing({ home, stateDir, pairingId });
    if (closing) return;
    if (record !== null) {
      enterEnrolled(record);
      return;
    }
    session = null;
    phase = "expired";
    renderer.renderExpired();
  }

  async function revokeEnrolledDevice() {
    phase = "revoking";
    try {
      await removeKeyLine(home, enrolled.line);
    } catch (error) {
      phase = "revoked";
      renderer.renderRevokeFailed(error.message);
      return;
    }
    phase = "revoked";
    renderer.renderRevoked(enrolled);
  }

  async function startCeremony() {
    session = await beginPairing({ home, stateDir });
    const { pairingId } = session;
    expiryTimer = timers.setTimeout(() => {
      expiryTimer = null;
      if (!closing && phase === "qr") void expireCeremony(pairingId);
    }, ttlMs);
    lastPayload = {
      addresses: confirmedAddresses,
      port: currentConfig().sshPort,
      username: userInfo().username,
      hostKeyFingerprint: hostKey.fingerprint,
      bootstrapSeed: session.seed,
      expiresAt: session.expiresAt,
    };
    displayedCode = await renderer.renderPairingCode(lastPayload);
    enrollWatch = timers.setInterval(() => onEnrollmentPoll(pairingId), enrollPollMs);
  }

  async function copyDisplayedCode() {
    if (displayedCode === null || lastPayload === null || closing || phase !== "qr") return;
    const result = await copyPairingCode(displayedCode);
    if (closing || phase !== "qr") return;
    if (copiedTimer !== null) {
      timers.clearTimeout(copiedTimer);
      copiedTimer = null;
    }
    if (result.copied) {
      await renderer.renderPairingCode(lastPayload, { copied: true });
      copiedTimer = timers.setTimeout(() => {
        copiedTimer = null;
        if (!closing && phase === "qr" && lastPayload !== null) {
          void renderer.renderPairingCode(lastPayload);
        }
      }, copiedResetMs);
      return;
    }
    await renderer.renderPairingCode(lastPayload, { printedCode: displayedCode });
  }

  function startCeremonyOrDie(addresses) {
    if (addresses) confirmedAddresses = addresses;
    phase = "qr";
    startCeremony().catch((error) => {
      phase = "fatal";
      clearTimers();
      renderer.paintFatal(pairingStartFailed(error.message));
    });
  }

  renderer.renderChecklist(state, currentConfig());
  if (candidates.some((candidate) => mayBeTailscaleAddress(candidate.address))) {
    checklistConfig.tailscale = detectTailscaleSSH();
    if (checklistConfig.tailscale.enabled) {
      renderer.renderChecklist(state, currentConfig());
    }
  }

  readKeys((key) => {
    state = dispatchPopupKey(key, {
      closing,
      phase,
      state,
      onClose: (code) => void close(code),
      onRevoke: () => void revokeEnrolledDevice(),
      onCopy: () => void copyDisplayedCode(),
      onStartCeremony: (addresses) => startCeremonyOrDie(addresses),
      onRenderChecklist: (next) => renderer.renderChecklist(next, currentConfig()),
      onEmptySelection: () =>
        renderer.renderChecklist(state, currentConfig(), "Select at least one address."),
    });
  });
}
