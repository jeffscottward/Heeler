// Pairing popup pane (ADR 0007, herdr `[[panes]]` entrypoint "pair").
//
// Thin CLI entrypoint wiring real stdin/readline raw-key events into
// `runPairPopup` in ./pair-popup-flow.js.

import { emitKeypressEvents } from "node:readline";

import { isMainModule } from "./hook-runtime.js";
import { runPairPopup } from "./pair-popup-flow.js";

export function createTerminalKeyIO(stdin = process.stdin) {
  return {
    waitForAnyKey() {
      return new Promise((resolve) => {
        emitKeypressEvents(stdin);
        stdin.setRawMode(true);
        stdin.resume();
        stdin.once("keypress", () => resolve());
      });
    },
    readKeys(onKey) {
      emitKeypressEvents(stdin);
      stdin.setRawMode(true);
      stdin.resume();
      stdin.on("keypress", (_chunk, key) => onKey(key ?? {}));
    },
  };
}

export async function main(deps = {}) {
  const keyIO = createTerminalKeyIO(deps.stdin ?? process.stdin);
  await runPairPopup({
    ...keyIO,
    ...deps,
  });
}

if (isMainModule(import.meta.url)) {
  await main();
}
