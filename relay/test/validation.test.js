// Unit and invariant tests for relay validation, client IP extraction,
// Cloudflare Workers portability, and full src/ coverage completeness.

import { suite, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { validateActivity, validCounts } from "../src/validation.js";
import { clientIp } from "../src/worker.js";
import * as apnsClient from "../src/apns-client.js";
import * as apnsJwt from "../src/apns-jwt.js";
import * as rateLimit from "../src/rate-limit.js";

const SRC_DIR = fileURLToPath(new URL("../src", import.meta.url));

suite("clientIp", () => {
  test("prefers cf-connecting-ip over x-forwarded-for", () => {
    const req = new Request("https://relay.example/push", {
      headers: {
        "cf-connecting-ip": "203.0.113.10",
        "x-forwarded-for": "198.51.100.1, 198.51.100.2",
      },
    });
    assert.equal(clientIp(req), "203.0.113.10");
  });

  test("falls back to the first x-forwarded-for address trimmed", () => {
    const req = new Request("https://relay.example/push", {
      headers: { "x-forwarded-for": " 198.51.100.7 , 10.0.0.1" },
    });
    assert.equal(clientIp(req), "198.51.100.7");
  });

  test("falls back to 'unknown' when no client IP headers are present", () => {
    const req = new Request("https://relay.example/push");
    assert.equal(clientIp(req), "unknown");
  });
});

suite("validation edge cases", () => {
  test("validateActivity rejects non-object, null, and array inputs", () => {
    assert.deepEqual(validateActivity(null, 1_753_305_600), { error: "bad_json" });
    assert.deepEqual(validateActivity("scalar", 1_753_305_600), { error: "bad_json" });
    assert.deepEqual(validateActivity([], 1_753_305_600), { error: "bad_json" });
  });

  test("validCounts rejects three-key objects missing a required own property", () => {
    assert.equal(validCounts({ working: 0, blocked: 0, extra: 0 }), false);
    const protoBacked = Object.create({ done: 0 });
    protoBacked.working = 1;
    protoBacked.blocked = 0;
    protoBacked.other = 0;
    assert.equal(validCounts(protoBacked), false);
  });
});

suite("relay source invariants", () => {
  test("every relay/src/*.js module is loaded and uses zero node:* imports", async () => {
    const files = readdirSync(SRC_DIR)
      .filter((name) => name.endsWith(".js"))
      .sort();
    assert.ok(files.length > 0);
    assert.ok(apnsClient.APNS_HOSTS.production && apnsJwt.createApnsSigner && rateLimit.createFixedWindowLimiter);

    for (const file of files) {
      const source = readFileSync(join(SRC_DIR, file), "utf8");
      assert.doesNotMatch(
        source,
        /from\s+["']node:/,
        `relay/src/${file} must stay Cloudflare Workers compatible (no node:* imports)`,
      );
      await import(new URL(`../src/${file}`, import.meta.url));
    }
  });
});
