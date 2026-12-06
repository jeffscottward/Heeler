// Pure keypress routing for the pairing popup state machine.

import { qrKeyAction } from "./copy-pairing-code.js";
import { moveCursor, selectedAddresses, toggleAll, toggleCurrent } from "./select-list.js";

/**
 * Route one readline keypress for the current popup phase.
 * Returns the updated checklist state (unchanged outside `"select"`) and
 * invokes the caller's action callbacks for side effects.
 */
export function dispatchPopupKey(key, context) {
  const {
    closing,
    phase,
    state,
    onClose,
    onRevoke,
    onCopy,
    onStartCeremony,
    onRenderChecklist,
    onEmptySelection,
  } = context;

  if (closing || phase === "revoking" || phase === "expiring") return state;
  if (phase === "fatal") {
    onClose(1);
    return state;
  }
  if (key.name === "q" || key.name === "escape" || (key.ctrl && key.name === "c")) {
    onClose(0);
    return state;
  }
  if (phase === "enrolled") {
    if (key.name === "r") onRevoke();
    else onClose(0);
    return state;
  }
  if (phase === "revoked") {
    onClose(0);
    return state;
  }
  if (phase === "qr") {
    if (qrKeyAction(key) === "copy") onCopy();
    else onClose(0);
    return state;
  }
  if (phase === "expired") {
    if (key.name === "return") onStartCeremony();
    else onClose(0);
    return state;
  }

  let next = state;
  switch (key.name) {
    case "up":
    case "k":
      next = moveCursor(state, -1);
      break;
    case "down":
    case "j":
      next = moveCursor(state, 1);
      break;
    case "space":
      next = toggleCurrent(state);
      break;
    case "a":
      next = toggleAll(state);
      break;
    case "return": {
      const addresses = selectedAddresses(state);
      if (addresses.length === 0) {
        onEmptySelection();
        return state;
      }
      onStartCeremony(addresses);
      return state;
    }
    default:
      return state;
  }
  onRenderChecklist(next);
  return next;
}
