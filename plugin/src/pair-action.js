// "Pair a mobile device" action: opens the pairing popup pane.
//
// Actions run headless; the interactive checklist and QR live in the popup
// pane entrypoint (placement = "popup" in herdr-plugin.toml). Calling back
// through HERDR_BIN_PATH keeps this portable across socket transports.

import { spawnSync } from "node:child_process";

import { isMainModule } from "./hook-runtime.js";

export function runPairAction({
  env = process.env,
  spawnSyncFn = spawnSync,
  stderr = process.stderr,
} = {}) {
  const herdr = env.HERDR_BIN_PATH ?? "herdr";
  const plugin = env.HERDR_PLUGIN_ID ?? "heeler";

  const result = spawnSyncFn(
    herdr,
    ["plugin", "pane", "open", "--plugin", plugin, "--entrypoint", "pair"],
    { stdio: "inherit" },
  );

  if (result.error) {
    stderr.write(`failed to run herdr: ${result.error.message}\n`);
  }
  return result.status ?? 1;
}

if (isMainModule(import.meta.url)) {
  process.exit(runPairAction());
}
