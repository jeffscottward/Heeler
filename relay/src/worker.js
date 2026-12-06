// herdr Push Relay (ADR 0008): a stateless forwarder from Hosts to APNs.
//
// One endpoint, POST /push. Bodies without `kind` are the original alert
// path (plugin notify hook): device token, APNs environment, encrypted
// envelope, optional collapse key. The relay signs the APNs provider JWT
// with the deploy-time .p8 secret, wraps the envelope verbatim in a
// mutable-content alert push, forwards it, and relays Apple's verdict
// back — 410 Unregistered included, so the plugin can prune dead tokens.
//
// `kind: "liveactivity"` is the Live Activity path (see
// docs/agents/live-activity-contract.md): same JWT and host selection, a
// derived `${APNS_TOPIC}.push-type.liveactivity` topic, and an `aps`
// content-state that carries plaintext counts plus the still-opaque
// envelope. The alert path rejects any body that carries a `kind` field.
//
// No accounts, no database, no queue, no retries (the plugin retries).
// The relay never parses the envelope: it sees ciphertext and a token,
// nothing else. Nothing here may depend on the deployment origin — callers
// can point plugin and app at any base URL.

import { createApnsSigner } from "./apns-jwt.js";
import { forwardToApns } from "./apns-client.js";
import { createFixedWindowLimiter } from "./rate-limit.js";
import {
  MAX_APNS_PAYLOAD_BYTES,
  MAX_REQUEST_BYTES,
  prepareApnsRequest,
  utf8ByteLength,
} from "./validation.js";

const DEFAULT_IP_LIMIT_PER_MIN = 120;
const DEFAULT_TOKEN_LIMIT_PER_MIN = 60;

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function configString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** @returns {{teamId: string, keyId: string, p8: string, topic: string} | null} */
function readConfig(env) {
  const teamId = configString(env.APNS_TEAM_ID);
  const keyId = configString(env.APNS_KEY_ID);
  const p8 = configString(env.APNS_KEY_P8);
  const topic = configString(env.APNS_TOPIC);
  if (teamId === null || keyId === null || p8 === null || topic === null) {
    return null;
  }
  return { teamId, keyId, p8, topic };
}

export function clientIp(request) {
  const connectingIp = request.headers.get("cf-connecting-ip");
  if (connectingIp !== null) {
    return connectingIp;
  }
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded !== null) {
    return forwarded.split(",")[0].trim();
  }
  return "unknown";
}

function limitPerMinute(value, fallback) {
  const limit = Number(value);
  return Number.isInteger(limit) && limit > 0 ? limit : fallback;
}

function rateLimited(verdict) {
  return json(429, { error: "rate_limited" }, { "retry-after": String(verdict.retryAfterSeconds) });
}

/**
 * Build a relay instance: the fetch handler plus its per-instance JWT cache
 * and rate-limit windows. Exported so tests get a fresh instance each; the
 * default export below is the one Cloudflare runs.
 */
export function createRelay() {
  const signer = createApnsSigner();
  const ipLimiter = createFixedWindowLimiter();
  const tokenLimiter = createFixedWindowLimiter();

  return {
    /**
     * @param {Request} request
     * @param {Record<string, string>} env
     * @returns {Promise<Response>}
     */
    async fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname !== "/push") {
        return json(404, { error: "not_found" });
      }
      if (request.method !== "POST") {
        return json(405, { error: "method_not_allowed" }, { allow: "POST" });
      }
      const config = readConfig(env);
      if (config === null) {
        return json(500, { error: "relay_misconfigured" });
      }

      const nowMs = Date.now();
      const ipVerdict = ipLimiter.check(
        clientIp(request),
        limitPerMinute(env.RATE_LIMIT_IP_PER_MIN, DEFAULT_IP_LIMIT_PER_MIN),
        nowMs,
      );
      if (!ipVerdict.allowed) {
        return rateLimited(ipVerdict);
      }

      const bodyText = await request.text();
      if (utf8ByteLength(bodyText) > MAX_REQUEST_BYTES) {
        return json(413, { error: "request_too_large" });
      }
      let parsed;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        return json(400, { error: "bad_json" });
      }

      const prepared = prepareApnsRequest(parsed, config.topic, Math.floor(nowMs / 1000));
      if ("error" in prepared) {
        return json(400, { error: prepared.error });
      }

      const tokenVerdict = tokenLimiter.check(
        prepared.token,
        limitPerMinute(env.RATE_LIMIT_TOKEN_PER_MIN, DEFAULT_TOKEN_LIMIT_PER_MIN),
        nowMs,
      );
      if (!tokenVerdict.allowed) {
        return rateLimited(tokenVerdict);
      }

      if (utf8ByteLength(prepared.apnsBody) > MAX_APNS_PAYLOAD_BYTES) {
        return json(413, { error: "payload_too_large" });
      }

      let jwt;
      try {
        jwt = await signer.getToken(config, nowMs);
      } catch {
        return json(500, { error: "relay_misconfigured" });
      }

      const result = await forwardToApns({
        environment: prepared.environment,
        token: prepared.token,
        jwt,
        apnsHeaders: prepared.apnsHeaders,
        apnsBody: prepared.apnsBody,
      });
      return json(result.status, result.body);
    },
  };
}

export default createRelay();
