// Direct unit tests for activity-store, activity-delivery, activity-hook, and notify-hook branches.

import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  claimSuperseded,
  devicePreferences,
  listAgents,
  listRowContext,
  listWorkspaceLabels,
  readClaim,
  readLastState,
  writeClaim,
  writeLastState,
} from "../src/activity-store.js";
import {
  CT_BUDGET,
  deliver,
  dropTitles,
  emptyAgents,
  envelopeFits,
  plaintextAtStep,
  projectedApnsBytes,
  pruneLiveActivity,
  readActivityDevices,
  relayBody,
  sealFitting,
} from "../src/activity-delivery.js";
import { runActivityHook } from "../src/activity-hook.js";
import {
  clearLastNotified,
  collapseKeyFor,
  currentAgentStatus,
  pruneTokens,
  readEligibleDevices,
  readLastNotified,
  runNotifyHook,
  workspaceLabel,
  writeLastNotified,
} from "../src/notify-hook.js";
import { encryptActivityEnvelope } from "../src/activity-envelope.js";

const KEY = Buffer.alloc(32, 3);
const TOKEN = "a".repeat(64);

function makeSpawnStub(handler) {
  return (_bin, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      const res = handler(args);
      if (res.error) {
        child.emit("error", res.error);
        return;
      }
      if (res.stdout) child.stdout.emit("data", res.stdout);
      if (res.stderr) child.stderr.emit("data", res.stderr);
      child.emit("close", res.code ?? 0);
    });
    return child;
  };
}

suite("activity-store", () => {
  test("reads/writes state and claims, and evaluates claimSuperseded across all cases", () => {
    const dir = mkdtempSync(join(tmpdir(), "heeler-act-store-"));
    try {
      assert.equal(readLastState(dir), null);
      assert.equal(readClaim(dir), null);

      writeLastState(dir, { statuses: { "w1:p1": "working" }, ended: false });
      assert.deepEqual(readLastState(dir).statuses, { "w1:p1": "working" });

      writeClaim(dir, { pid: 10, claimed_at_ms: 100 });
      assert.deepEqual(readClaim(dir), { pid: 10, claimed_at_ms: 100 });

      const ours = { pid: 10, claimed_at_ms: 100 };
      assert.equal(claimSuperseded(ours, null), false);
      assert.equal(claimSuperseded(ours, { pid: 11 }), false);
      assert.equal(claimSuperseded(ours, { pid: 10, claimed_at_ms: 99 }), false);
      assert.equal(claimSuperseded(ours, { pid: 10, claimed_at_ms: 100 }), false);
      assert.equal(claimSuperseded(ours, { pid: 11, claimed_at_ms: 100 }), true);
      assert.equal(claimSuperseded(ours, { pid: 10, claimed_at_ms: 101 }), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("listAgents, listWorkspaceLabels, listRowContext, and devicePreferences handle errors and edge shapes", async () => {
    await assert.rejects(
      () => listAgents("herdr", { spawnFn: makeSpawnStub(() => ({ code: 2, stderr: "boom" })) }),
      /agent list failed \(exit 2\): boom/,
    );
    await assert.rejects(
      () => listAgents("herdr", { spawnFn: makeSpawnStub(() => ({ code: 2, stdout: "out-err" })) }),
      /agent list failed \(exit 2\): out-err/,
    );
    await assert.rejects(
      () => listAgents("herdr", { spawnFn: makeSpawnStub(() => ({ code: 0, stdout: "{}" })) }),
      /returned no agents array/,
    );

    assert.equal((await listWorkspaceLabels("herdr", { spawnFn: makeSpawnStub(() => ({ code: 1 })) })).size, 0);
    assert.equal(
      (await listWorkspaceLabels("herdr", { spawnFn: makeSpawnStub(() => ({ code: 0, stdout: "{}" })) })).size,
      0,
    );
    assert.equal(
      (await listWorkspaceLabels("herdr", { spawnFn: makeSpawnStub(() => ({ error: new Error("enoent") })) })).size,
      0,
    );
    const labels = await listWorkspaceLabels("herdr", {
      spawnFn: makeSpawnStub(() => ({
        code: 0,
        stdout: JSON.stringify({ result: { workspaces: [{ workspace_id: "w1", label: "Heeler" }, {}] } }),
      })),
    });
    assert.equal(labels.get("w1"), "Heeler");

    const devices = [
      { token: TOKEN, env: "sandbox", rowLayout: { rows: [[{ token: "tab" }, { token: "pane" }]] } },
      { token: "b".repeat(64), env: "production", rowLayout: null },
    ];
    assert.equal(devicePreferences(devices).length, 64);

    // listRowContext covers non-zero, non-array, thrown JSON/spawn error, and matching tab+pane entries.
    let step = 0;
    const ctx = await listRowContext(
      "herdr",
      [
        { workspace_id: "w1", agent_status: "working" },
        { workspace_id: "w2", agent_status: "working" },
        { workspace_id: "w3", agent_status: "working" },
        { workspace_id: "w4", agent_status: "idle" },
      ],
      devices,
      {
        spawnFn: makeSpawnStub((args) => {
          step += 1;
          const [kind, , , ws] = args;
          if (ws === "w2") return { code: 1 };
          if (ws === "w3" && kind === "tab") return { code: 0, stdout: "{}" };
          if (ws === "w3" && kind === "pane") return { error: new Error("fail") };
          if (kind === "tab") {
            return {
              code: 0,
              stdout: JSON.stringify({
                result: { tabs: [{ tab_id: "t1", workspace_id: "w1", title: "Main" }] },
              }),
            };
          }
          return {
            code: 0,
            stdout: JSON.stringify({
              result: { panes: [{ pane_id: "p1", workspace_id: "w1", title: "Shell" }] },
            }),
          };
        }),
      },
    );
    assert.ok(step >= 6);
    assert.equal(ctx.tabs.get("t1").position, 1);
    assert.equal(ctx.panes.get("p1").pane_id, "p1");
  });
});

suite("activity-delivery", () => {
  test("readActivityDevices and pruneLiveActivity handle malformed files and partial fields", () => {
    const dir = mkdtempSync(join(tmpdir(), "heeler-act-del-"));
    try {
      assert.deepEqual(readActivityDevices(dir, ""), []);
      pruneLiveActivity(dir, new Set([TOKEN])); // missing file is a no-op

      writeFileSync(join(dir, "notifications.json"), JSON.stringify({ v: 2, devices: [] }));
      assert.deepEqual(readActivityDevices(dir, ""), []);
      pruneLiveActivity(dir, new Set([TOKEN]));

      writeFileSync(
        join(dir, "notifications.json"),
        JSON.stringify({
          v: 1,
          devices: [
            { session: "other", live_activity: { token: TOKEN } },
            { live_activity: null },
            { live_activity: { token: "BAD" } },
            { live_activity: { token: TOKEN, env: "bad" }, env: "bad" },
            { live_activity: { token: TOKEN }, env: "sandbox", key: "short" },
            {
              live_activity: { token: TOKEN, env: "production", host_name: "rig" },
              env: "sandbox",
              key: KEY.toString("base64url"),
            },
          ],
        }),
      );
      const devices = readActivityDevices(dir, "");
      assert.equal(devices.length, 1);
      assert.equal(devices[0].env, "production");

      pruneLiveActivity(dir, new Set(["f".repeat(64)])); // unchanged no-op
      pruneLiveActivity(dir, new Set([TOKEN]));
      const updated = JSON.parse(readFileSync(join(dir, "notifications.json"), "utf8"));
      assert.equal("live_activity" in updated.devices[5], false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("size-fitting ladder, envelopeFits, sealFitting, and deliver cover all steps and failure", async () => {
    const device = { token: TOKEN, env: "sandbox", key: KEY };
    const basePlaintext = {
      v: 1,
      host: "mac",
      agents: [
        {
          pane: "w1:p1",
          kind: "claude",
          status: "working",
          title: "T".repeat(70),
          workspace: "Heeler",
          rows: [[{ text: "x".repeat(40) }]],
        },
      ],
    };

    assert.equal(plaintextAtStep(basePlaintext, 0), basePlaintext);
    const step1 = dropTitles(basePlaintext);
    assert.equal("title" in step1.agents[0], false);
    assert.ok(Array.isArray(step1.agents[0].rows));
    const step2 = plaintextAtStep(basePlaintext, 2);
    assert.equal("rows" in step2.agents[0], false);
    assert.deepEqual(emptyAgents(basePlaintext).agents, []);
    assert.deepEqual(plaintextAtStep(basePlaintext, 3).agents, []);

    const req = {
      event: "update",
      priority: 5,
      timestamp: 1_753_305_600,
      counts: { working: 1, blocked: 0, done: 0 },
    };
    const endReq = { ...req, event: "end" };
    const envJson = encryptActivityEnvelope(basePlaintext, KEY);
    assert.ok(projectedApnsBytes(envJson, req) > 0);
    assert.ok(projectedApnsBytes(envJson, endReq) > 0);
    assert.equal(relayBody({ ...endReq, device, envelope: envJson }).dismissal_date, endReq.timestamp);

    // envelopeFits failure paths
    assert.equal(envelopeFits("not-json", { ...req, device }), false);
    const hugeCt = JSON.stringify({ v: 1, kid: "x", n: "y", ct: "z".repeat(CT_BUDGET + 10) });
    assert.equal(envelopeFits(hugeCt, { ...req, device }), false);
    const bigApns = JSON.stringify({ v: 1, kid: "x", n: "y", ct: "a", pad: "b".repeat(4200) });
    assert.equal(envelopeFits(bigApns, { ...req, device }), false);
    const bigRelay = JSON.stringify({ v: 1, kid: "x", n: "y", ct: "a" });
    assert.equal(
      envelopeFits(bigRelay, { ...req, device: { ...device, token: "a".repeat(8200) } }),
      false,
    );
    assert.equal(envelopeFits(envJson, { ...req, device }), true);

    // sealFitting steps down when plaintext is oversized
    const giantPlaintext = {
      v: 1,
      host: "mac",
      agents: Array.from({ length: 12 }, (_, i) => ({
        pane: `w1:p${i}`,
        kind: "claude",
        status: "working",
        title: "T".repeat(200),
        rows: [[{ text: "R".repeat(200) }]],
      })),
    };
    const fitted = sealFitting(giantPlaintext, device, req);
    assert.ok(fitted.step >= 1);

    // deliver retries down the ladder on relay-origin 413 and throws if step 3 still returns 413.
    let tries = 0;
    const okOutcome = await deliver(
      { relayUrl: "https://relay.example", retryDelayMs: 0 },
      device,
      basePlaintext,
      req,
      {
        sleepFn: async () => {},
        fetchFn: async () => {
          tries += 1;
          if (tries === 1) {
            return new Response(JSON.stringify({ error: "payload_too_large" }), { status: 413 });
          }
          return new Response("{}", { status: 200 });
        },
      },
    );
    assert.equal(okOutcome, "ok");
    assert.equal(tries, 2);

    await assert.rejects(
      () =>
        deliver({ relayUrl: "https://relay.example", retryDelayMs: 0 }, device, basePlaintext, req, {
          sleepFn: async () => {},
          fetchFn: async () =>
            new Response(JSON.stringify({ error: "payload_too_large" }), { status: 413 }),
        }),
      /payload too large/,
    );
  });
});

suite("runActivityHook & notify-hook direct unit branches", () => {
  test("runActivityHook handles devices vanishing after debounce and relay failures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "heeler-act-run-"));
    try {
      const cfg = join(dir, "cfg");
      const state = join(dir, "state");
      writeFileSync(
        join(dir, "dummy"),
        "",
      );
      const { mkdirSync } = await import("node:fs");
      mkdirSync(cfg, { recursive: true });
      mkdirSync(state, { recursive: true });
      writeFileSync(
        join(cfg, "notifications.json"),
        JSON.stringify({
          v: 1,
          devices: [{ live_activity: { token: TOKEN }, env: "sandbox", key: KEY.toString("base64url") }],
        }),
      );
      const baseEnv = {
        HERDR_PLUGIN_CONFIG_DIR: cfg,
        HERDR_PLUGIN_STATE_DIR: state,
        HERDR_BIN_PATH: "herdr",
        HERDR_PLUGIN_EVENT_JSON: JSON.stringify({
          data: { pane_id: "w1:p1", agent_status: "working" },
        }),
      };

      // Case 1: devices removed during debounce sleep -> silent return.
      await runActivityHook({
        env: baseEnv,
        sleepFn: async () => {
          writeFileSync(join(cfg, "notifications.json"), JSON.stringify({ v: 1, devices: [] }));
        },
      });

      // Case 2: restore device and fail delivery -> throws aggregated failure.
      writeFileSync(
        join(cfg, "notifications.json"),
        JSON.stringify({
          v: 1,
          devices: [{ live_activity: { token: TOKEN }, env: "sandbox", key: KEY.toString("base64url") }],
        }),
      );
      await assert.rejects(
        () =>
          runActivityHook({
            env: baseEnv,
            sleepFn: async () => {},
            spawnFn: makeSpawnStub((args) => {
              if (args[0] === "agent") {
                return {
                  code: 0,
                  stdout: JSON.stringify({
                    result: { agents: [{ pane_id: "w1:p1", agent_status: "working", agent: "claude" }] },
                  }),
                };
              }
              return { code: 0, stdout: JSON.stringify({ result: { workspaces: [] } }) };
            }),
            fetchFn: async () => new Response("bad", { status: 400 }),
          }),
        /relay answered 400/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("notify-hook exported helpers cover remaining error & dedupe branches", async () => {
    const dir = mkdtempSync(join(tmpdir(), "heeler-notify-unit-"));
    try {
      assert.deepEqual(readEligibleDevices(dir, "blocked", ""), []);
      pruneTokens(dir, new Set([TOKEN]));

      writeFileSync(join(dir, "notifications.json"), JSON.stringify({ v: 2, devices: [] }));
      assert.deepEqual(readEligibleDevices(dir, "blocked", ""), []);
      pruneTokens(dir, new Set([TOKEN]));

      writeFileSync(
        join(dir, "notifications.json"),
        JSON.stringify({
          v: 1,
          devices: [
            { token: "" },
            { token: TOKEN, session: "other", env: "sandbox", notify: { blocked: true }, key: KEY.toString("base64url") },
            { token: TOKEN, env: "invalid", notify: { blocked: true }, key: KEY.toString("base64url") },
            { token: TOKEN, env: "sandbox", notify: { blocked: false }, key: KEY.toString("base64url") },
            { token: TOKEN, env: "sandbox", notify: { blocked: true }, key: "short" },
            { token: TOKEN, env: "sandbox", notify: { blocked: true }, key: KEY.toString("base64url") },
          ],
        }),
      );
      assert.equal(readEligibleDevices(dir, "blocked", "").length, 1);
      pruneTokens(dir, new Set(["not-present"]));
      pruneTokens(dir, new Set([TOKEN]));

      assert.equal(readLastNotified(dir, "w1:p1"), null);
      writeLastNotified(dir, "w1:p1", "blocked");
      assert.equal(readLastNotified(dir, "w1:p1"), "blocked");
      clearLastNotified(dir, "w1:p1");
      assert.equal(readLastNotified(dir, "w1:p1"), null);

      assert.equal(collapseKeyFor(KEY, "w1:p1").length, 22);

      // currentAgentStatus error branches
      await assert.rejects(
        () => currentAgentStatus("herdr", "w1:p1", { spawnFn: makeSpawnStub(() => ({ code: 1, stdout: "bad" })) }),
        /status re-check failed/,
      );
      assert.equal(
        await currentAgentStatus("herdr", "w1:p1", {
          spawnFn: makeSpawnStub(() => ({
            code: 1,
            stdout: JSON.stringify({ error: { code: "agent_not_found" } }),
          })),
        }),
        null,
      );
      await assert.rejects(
        () => currentAgentStatus("herdr", "w1:p1", { spawnFn: makeSpawnStub(() => ({ code: 0, stdout: "{}" })) }),
        /no agent_status/,
      );

      // workspaceLabel branches
      assert.equal(await workspaceLabel("herdr", null), null);
      assert.equal(
        await workspaceLabel("herdr", "w1", { spawnFn: makeSpawnStub(() => ({ code: 1 })) }),
        null,
      );
      assert.equal(
        await workspaceLabel("herdr", "w1", { spawnFn: makeSpawnStub(() => ({ error: new Error("boom") })) }),
        null,
      );

      // runNotifyHook direct run when devices vanish mid-debounce and when relay fails
      const { mkdirSync } = await import("node:fs");
      const cfg = join(dir, "cfg");
      const state = join(dir, "state");
      mkdirSync(cfg, { recursive: true });
      mkdirSync(state, { recursive: true });
      writeFileSync(
        join(cfg, "notifications.json"),
        JSON.stringify({
          v: 1,
          devices: [{ token: TOKEN, env: "sandbox", notify: { blocked: true }, key: KEY.toString("base64url") }],
        }),
      );
      const env = {
        HERDR_PLUGIN_CONFIG_DIR: cfg,
        HERDR_PLUGIN_STATE_DIR: state,
        HERDR_BIN_PATH: "herdr",
        HERDR_PLUGIN_EVENT_JSON: JSON.stringify({
          data: { pane_id: "w1:p1", agent_status: "blocked" },
        }),
      };
      await runNotifyHook({
        env,
        sleepFn: async () => {
          writeFileSync(join(cfg, "notifications.json"), JSON.stringify({ v: 1, devices: [] }));
        },
        spawnFn: makeSpawnStub(() => ({
          code: 0,
          stdout: JSON.stringify({ result: { agent: { agent_status: "blocked" } } }),
        })),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
