// Pure terminal rendering helpers for the pairing popup pane (ADR 0007).

import QRCode from "qrcode";

import { commentOf } from "./authorized-keys.js";
import { encodePairingCode } from "./envelope.js";
import { fatalLines } from "./pair-fatal.js";
import { selectedAddresses } from "./select-list.js";
import { tailscaleSSHConflict } from "./tailscale-ssh.js";

// 2J clears the visible screen only; a QR taller than the viewport pushes
// rows into scrollback, which would resurface above later screens. 3J drops
// the scrollback too.
export const CLEAR = "\u001b[2J\u001b[3J\u001b[H";
export const HIDE_CURSOR = "\u001b[?25l";
export const SHOW_CURSOR = "\u001b[?25h";
export const BOLD = "\u001b[1m";
export const DIM = "\u001b[2m";
export const REVERSE = "\u001b[7m";
export const RESET = "\u001b[0m";

export function formatFatal(message) {
  const lines = [...fatalLines(message)];
  lines[0] = `${BOLD}${lines[0]}${RESET}`;
  lines[lines.length - 1] = `${DIM}${lines[lines.length - 1]}${RESET}`;
  return `${CLEAR}${lines.join("\n")}\n`;
}

export function formatChecklist(state, config, warning) {
  const lines = [
    `${BOLD}Pair a Heeler device${RESET}`,
    "",
    "Select the addresses the phone can reach this machine on:",
    "",
  ];
  state.items.forEach((item, index) => {
    const cursor = index === state.cursor ? `${REVERSE}>` : " ";
    const box = item.checked ? "[x]" : "[ ]";
    const label = `${item.address} ${DIM}(${item.interfaceName}, ${item.family})${RESET}`;
    lines.push(` ${cursor} ${box} ${label}${RESET}`);
  });
  lines.push("");
  lines.push(`SSH port ${BOLD}${config.sshPort}${RESET} ${DIM}(pair.json ssh_port)${RESET}`);
  // A rejected override stays on screen next to the port it failed to change:
  // the transient warning below is spent on checklist mistakes instead.
  if (config.warning) {
    lines.push(`${BOLD}${config.warning} Advertising ${config.sshPort}.${RESET}`);
  }
  // Follows the selection: checking a tailnet address raises it, unchecking
  // it again takes it away.
  const conflict = tailscaleSSHConflict({
    addresses: selectedAddresses(state),
    sshPort: config.sshPort,
    tailscale: config.tailscale,
  });
  if (conflict) {
    for (const line of conflict.split("\n")) {
      lines.push(`${BOLD}${line}${RESET}`);
    }
  }
  lines.push(`${DIM}up/down move, space toggle, a all, enter confirm, q quit${RESET}`);
  if (warning) {
    lines.push("");
    lines.push(`${BOLD}${warning}${RESET}`);
  }
  return `${CLEAR}${lines.join("\n")}\n`;
}

export async function formatPairingCode(
  payload,
  { copied = false, printedCode = null, rows, qrToString = QRCode.toString } = {},
) {
  const code = encodePairingCode(payload);
  const qr = await qrToString(code, { type: "terminal", small: true });
  const expires = new Date(payload.expiresAt * 1000).toLocaleTimeString();
  // QR first, starting at row 1. Writing more lines than the pane has rows
  // scrolls the earliest ones off the top, so clamp to the viewport.
  const hint = copied
    ? `${BOLD}copied${RESET} ${DIM}-- any other key close${RESET}`
    : `${BOLD}Scan with Heeler${RESET} ${DIM}-- c: copy pairing code, any other key close${RESET}`;
  const lines = [
    ...qr.trimEnd().split("\n"),
    hint,
    `${BOLD}${payload.username}${RESET} on port ${BOLD}${payload.port}${RESET}`,
    `Host key ${payload.hostKeyFingerprint}`,
    `Addresses: ${payload.addresses.join(", ")}`,
    `Code valid until ${BOLD}${expires}${RESET}, single use`,
  ];
  const visible = Number.isInteger(rows) && rows > 0 ? lines.slice(0, rows) : lines;
  let output = `${CLEAR}${visible.join("\n")}`;
  // pbcopy is macOS-only; when copy fails, print the exact envelope after the
  // clamped QR so it can be selected by hand even if the footer was trimmed.
  if (printedCode !== null) {
    output += `\n${printedCode}`;
  }
  return { code, output };
}

export function formatExpired() {
  const lines = [
    `${BOLD}Pairing Code expired${RESET}`,
    "",
    "The Bootstrap Key was removed; the old QR is now useless.",
    "",
    `${DIM}enter generate a new code, any other key close${RESET}`,
  ];
  return `${CLEAR}${lines.join("\n")}\n`;
}

export function formatEnrolled(record) {
  const comment = commentOf(record.line);
  const label = comment.length > 0 ? `${BOLD}${comment}${RESET}` : `${DIM}(no label)${RESET}`;
  const lines = [
    `${BOLD}Device paired${RESET}`,
    "",
    "A device just enrolled its Device Key on this machine:",
    "",
    `  Fingerprint  ${BOLD}${record.fingerprint}${RESET}`,
    `  Label        ${label}`,
    "",
    "If this was not you, revoke it now to lock that device out.",
    "",
    `${DIM}r revoke this device, any other key close${RESET}`,
  ];
  return `${CLEAR}${lines.join("\n")}\n`;
}

export function formatRevoked(record) {
  const lines = [
    `${BOLD}Device Key revoked${RESET}`,
    "",
    `${DIM}${record.fingerprint}${RESET}`,
    "was removed from authorized_keys; that device can no longer connect.",
    "",
    `${DIM}Press any key to close.${RESET}`,
  ];
  return `${CLEAR}${lines.join("\n")}\n`;
}

export function formatRevokeFailed(message) {
  const lines = [
    `${BOLD}Could not revoke the Device Key${RESET}`,
    "",
    message,
    "",
    "Remove the enrolled line from ~/.ssh/authorized_keys by hand.",
    "",
    `${DIM}Press any key to close.${RESET}`,
  ];
  return `${CLEAR}${lines.join("\n")}\n`;
}

export function createPopupRenderer({ stdout = process.stdout, qrToString = QRCode.toString } = {}) {
  return {
    paintFatal(message) {
      stdout.write(formatFatal(message));
    },
    renderChecklist(state, config, warning) {
      stdout.write(formatChecklist(state, config, warning));
    },
    async renderPairingCode(payload, options = {}) {
      const { code, output } = await formatPairingCode(payload, {
        ...options,
        rows: stdout.rows,
        qrToString,
      });
      stdout.write(output);
      return code;
    },
    renderExpired() {
      stdout.write(formatExpired());
    },
    renderEnrolled(record) {
      stdout.write(formatEnrolled(record));
    },
    renderRevoked(record) {
      stdout.write(formatRevoked(record));
    },
    renderRevokeFailed(message) {
      stdout.write(formatRevokeFailed(message));
    },
  };
}
