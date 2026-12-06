#!/usr/bin/env node
// Startup hooks have no event JSON, state directory, or CLI dependency.
import { isMainModule } from "./hook-runtime.js";
import { refreshSidebarSnapshot } from "./sidebar-config.js";

export function runSidebarHook({
  env = process.env,
  refresh = refreshSidebarSnapshot,
  logError = console.error,
} = {}) {
  try {
    const configDir = env.HERDR_PLUGIN_CONFIG_DIR;
    if (!configDir) throw new Error("HERDR_PLUGIN_CONFIG_DIR is not set");
    refresh(configDir);
    return 0;
  } catch (error) {
    logError(`sidebar-hook: ${error.code ?? error.message}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = runSidebarHook();
}
