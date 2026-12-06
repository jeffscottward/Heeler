// Unit and CLI tests for pair-action.js and sidebar-hook.js.

import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { runPairAction } from "../src/pair-action.js";
import { runSidebarHook } from "../src/sidebar-hook.js";

const PAIR_ACTION_SCRIPT = fileURLToPath(new URL("../src/pair-action.js", import.meta.url));
const SIDEBAR_HOOK_SCRIPT = fileURLToPath(new URL("../src/sidebar-hook.js", import.meta.url));

suite("pair-action", () => {
  test("invokes herdr pane open with defaults and custom env overrides", () => {
    const calls = [];
    const status = runPairAction({
      env: {},
      spawnSyncFn: (cmd, args, opts) => {
        calls.push({ cmd, args, opts });
        return { status: 0 };
      },
    });
    assert.equal(status, 0);
    assert.deepEqual(calls[0], {
      cmd: "herdr",
      args: ["plugin", "pane", "open", "--plugin", "heeler", "--entrypoint", "pair"],
      opts: { stdio: "inherit" },
    });

    const customStatus = runPairAction({
      env: { HERDR_BIN_PATH: "/opt/herdr", HERDR_PLUGIN_ID: "custom" },
      spawnSyncFn: (cmd, args) => {
        calls.push({ cmd, args });
        return { status: 7 };
      },
    });
    assert.equal(customStatus, 7);
    assert.equal(calls[1].cmd, "/opt/herdr");
    assert.deepEqual(calls[1].args, [
      "plugin",
      "pane",
      "open",
      "--plugin",
      "custom",
      "--entrypoint",
      "pair",
    ]);
  });

  test("logs spawn error and defaults null status to 1", () => {
    const errChunks = [];
    const status = runPairAction({
      env: {},
      stderr: { write: (s) => errChunks.push(s) },
      spawnSyncFn: () => ({ status: null, error: new Error("ENOENT") }),
    });
    assert.equal(status, 1);
    assert.match(errChunks.join(""), /failed to run herdr: ENOENT/);
  });

  test("CLI subprocess exits 1 when HERDR_BIN_PATH is missing", () => {
    const res = spawnSync(process.execPath, [PAIR_ACTION_SCRIPT], {
      env: { ...process.env, HERDR_BIN_PATH: "/nonexistent/herdr-binary-xyz" },
      encoding: "utf8",
    });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /failed to run herdr:/);
  });
});

suite("sidebar-hook", () => {
  test("returns 0 when refresh succeeds and 1 when env is missing or refresh throws", () => {
    const seen = [];
    assert.equal(
      runSidebarHook({
        env: { HERDR_PLUGIN_CONFIG_DIR: "/tmp/cfg" },
        refresh: (dir) => seen.push(dir),
      }),
      0,
    );
    assert.deepEqual(seen, ["/tmp/cfg"]);

    const errors = [];
    assert.equal(
      runSidebarHook({
        env: {},
        logError: (msg) => errors.push(msg),
      }),
      1,
    );
    assert.match(errors[0], /HERDR_PLUGIN_CONFIG_DIR is not set/);

    const errWithCode = Object.assign(new Error("boom"), { code: "EACCES" });
    assert.equal(
      runSidebarHook({
        env: { HERDR_PLUGIN_CONFIG_DIR: "/tmp/cfg" },
        refresh: () => {
          throw errWithCode;
        },
        logError: (msg) => errors.push(msg),
      }),
      1,
    );
    assert.match(errors[1], /EACCES/);
  });

  test("CLI subprocess exits 1 when HERDR_PLUGIN_CONFIG_DIR is unset", () => {
    const env = { ...process.env };
    delete env.HERDR_PLUGIN_CONFIG_DIR;
    const res = spawnSync(process.execPath, [SIDEBAR_HOOK_SCRIPT], { env, encoding: "utf8" });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /HERDR_PLUGIN_CONFIG_DIR is not set/);
  });
});
