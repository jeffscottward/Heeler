// Unit tests for shared hook-runtime primitives.

import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  isMainModule,
  isRelayOrigin413,
  parseStatusEvent,
  postRelayPush,
  requireEnv,
  runHerdr,
  writeAtomic,
} from "../src/hook-runtime.js";

suite("hook-runtime", () => {
  test("isMainModule handles missing argv1, direct paths, symlinks, and missing files", () => {
    const dir = mkdtempSync(join(tmpdir(), "heeler-runtime-"));
    try {
      const target = join(dir, "entry.js");
      const link = join(dir, "entry-link.js");
      writeFileSync(target, "");
      symlinkSync(target, link);
      const targetUrl = pathToFileURL(target).href;

      assert.equal(isMainModule(targetUrl, undefined), false);
      assert.equal(isMainModule(targetUrl, ""), false);
      assert.equal(isMainModule(targetUrl, target), true);
      assert.equal(isMainModule(targetUrl, link), true);
      assert.equal(isMainModule(pathToFileURL(join(dir, "missing.js")).href, join(dir, "missing.js")), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("requireEnv returns value or throws when missing/empty", () => {
    assert.equal(requireEnv("FOO", { FOO: "bar" }), "bar");
    assert.throws(() => requireEnv("FOO", {}), /FOO is not set/);
    assert.throws(() => requireEnv("FOO", { FOO: "" }), /FOO is not set/);
  });

  test("parseStatusEvent validates required fields and normalizes optional ones", () => {
    assert.deepEqual(
      parseStatusEvent(
        JSON.stringify({
          data: {
            pane_id: "w1:p2",
            agent_status: "Blocked",
            agent: "claude",
            workspace_id: "w1",
            title: "Fixing tests",
          },
        }),
      ),
      {
        paneId: "w1:p2",
        status: "blocked",
        agentKind: "claude",
        workspaceId: "w1",
        title: "Fixing tests",
      },
    );
    assert.throws(() => parseStatusEvent("not-json"), /not JSON/);
    assert.throws(() => parseStatusEvent(JSON.stringify({ data: {} })), /pane_id missing/);
    assert.throws(
      () => parseStatusEvent(JSON.stringify({ data: { pane_id: "w1:p1" } })),
      /agent_status missing/,
    );
  });

  test("writeAtomic writes atomically and runHerdr collects output or propagates spawn error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "heeler-atomic-"));
    try {
      const file = join(dir, "out.txt");
      writeAtomic(file, "hello");
      assert.equal(readFileSync(file, "utf8"), "hello");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const ok = await runHerdr(process.execPath, ["-e", "process.stdout.write('ok'); process.stderr.write('err');"]);
    assert.equal(ok.code, 0);
    assert.equal(ok.stdout, "ok");
    assert.equal(ok.stderr, "err");

    await assert.rejects(() => runHerdr("/nonexistent/herdr-xyz", []));
  });

  test("isRelayOrigin413 distinguishes relay JSON error bodies from proxies", () => {
    assert.equal(isRelayOrigin413(JSON.stringify({ error: "payload_too_large" })), true);
    assert.equal(isRelayOrigin413(JSON.stringify({ reason: "PayloadTooLarge" })), false);
    assert.equal(isRelayOrigin413("<html>413</html>"), false);
  });

  test("postRelayPush handles ok, 410, relay-origin 413, retries, and failures", async () => {
    const token = "a".repeat(64);
    const noopSleep = async () => {};

    assert.equal(
      await postRelayPush({
        relayUrl: "https://relay.example",
        body: { token },
        tokenForLog: token,
        retryDelayMs: 0,
        sleepFn: noopSleep,
        fetchFn: async () => new Response("{}", { status: 200 }),
      }),
      "ok",
    );

    assert.equal(
      await postRelayPush({
        relayUrl: "https://relay.example",
        body: { token },
        tokenForLog: token,
        retryDelayMs: 0,
        sleepFn: noopSleep,
        fetchFn: async () => new Response("{}", { status: 410 }),
      }),
      "pruned",
    );

    assert.equal(
      await postRelayPush({
        relayUrl: "https://relay.example",
        body: { token },
        tokenForLog: token,
        retryDelayMs: 0,
        handleRelayOrigin413: true,
        sleepFn: noopSleep,
        fetchFn: async () =>
          new Response(JSON.stringify({ error: "payload_too_large" }), { status: 413 }),
      }),
      "too_large",
    );

    // When handleRelayOrigin413 is false (notify-hook), 413 throws immediately without retrying.
    let attempts = 0;
    await assert.rejects(
      () =>
        postRelayPush({
          relayUrl: "https://relay.example",
          body: { token },
          tokenForLog: token,
          retryDelayMs: 0,
          handleRelayOrigin413: false,
          sleepFn: noopSleep,
          fetchFn: async () => {
            attempts += 1;
            return new Response(JSON.stringify({ error: "payload_too_large" }), { status: 413 });
          },
        }),
      /relay answered 413/,
    );
    assert.equal(attempts, 1);

    // Retries network failure, 429, and 500 then throws.
    let calls = 0;
    await assert.rejects(
      () =>
        postRelayPush({
          relayUrl: "https://relay.example",
          body: { token },
          tokenForLog: token,
          retryDelayMs: 0,
          sleepFn: noopSleep,
          fetchFn: async () => {
            calls += 1;
            if (calls === 1) throw new Error("ECONNRESET");
            if (calls === 2) return new Response("rate", { status: 429 });
            return { ok: false, status: 503, text: () => Promise.reject(new Error("read fail")) };
          },
        }),
      /relay answered 503/,
    );
    assert.equal(calls, 3);
  });
});
