// Push Relay request validation and APNs body construction (ADR 0008,
// docs/agents/live-activity-contract.md).
//
// Pure Web Standard APIs only (Cloudflare Workers compatible, zero deps).

// APNs caps alert-push and live-activity payloads at 4 KB; the request cap
// just bounds the work spent on garbage before validation.
export const MAX_APNS_PAYLOAD_BYTES = 4096;
export const MAX_REQUEST_BYTES = 8192;
// APNs caps apns-collapse-id at 64 bytes.
const MAX_COLLAPSE_ID_BYTES = 64;
// Lowercase hex per the registration file contract; bounded but not pinned
// to 64 chars, since Apple says token length may change.
const TOKEN_PATTERN = /^[0-9a-f]{16,200}$/;

// Live Activity timestamp must land in [now - 86400, now + 300] seconds.
const TIMESTAMP_PAST_SECONDS = 86_400;
const TIMESTAMP_FUTURE_SECONDS = 300;
const COUNT_MAX = 999;

// The extension rewrites title and body after decrypting; this generic text
// is what iOS shows if that fails, so it must never look alarming.
export const FALLBACK_ALERT = { title: "Heeler", body: "Agent update" };

const encoder = new TextEncoder();

export function utf8ByteLength(text) {
  return encoder.encode(text).byteLength;
}

/**
 * Validate an alert-path push request body. Any body that carries a `kind`
 * field is rejected so the discriminator cannot leak onto this path.
 *
 * @returns {{error: string} | {token: string, environment: "production"|"sandbox", envelope: string, collapse: string|undefined}}
 */
export function validatePush(body) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "bad_json" };
  }
  if ("kind" in body) {
    return { error: "bad_kind" };
  }
  const { token, env, envelope, collapse } = body;
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
    return { error: "bad_token" };
  }
  if (env !== "production" && env !== "sandbox") {
    return { error: "bad_env" };
  }
  if (typeof envelope !== "string" || envelope.length === 0) {
    return { error: "bad_envelope" };
  }
  if (collapse !== undefined) {
    if (
      typeof collapse !== "string" ||
      collapse.length === 0 ||
      utf8ByteLength(collapse) > MAX_COLLAPSE_ID_BYTES
    ) {
      return { error: "bad_collapse" };
    }
  }
  return { token, environment: env, envelope, collapse };
}

/**
 * Validate Live Activity status counts (`working`, `blocked`, `done`).
 *
 * @param {unknown} counts
 * @returns {boolean}
 */
export function validCounts(counts) {
  if (typeof counts !== "object" || counts === null || Array.isArray(counts)) {
    return false;
  }
  const keys = Object.keys(counts);
  if (keys.length !== 3) {
    return false;
  }
  for (const key of ["working", "blocked", "done"]) {
    if (!Object.hasOwn(counts, key)) {
      return false;
    }
    const value = counts[key];
    if (!Number.isInteger(value) || value < 0 || value > COUNT_MAX) {
      return false;
    }
  }
  return true;
}

/**
 * Validate a Live Activity push request body. Envelope is accepted as a
 * non-empty string and never parsed; collapse must be absent.
 *
 * @param {unknown} body
 * @param {number} nowSeconds
 * @returns {{error: string} | {
 *   token: string,
 *   environment: "production"|"sandbox",
 *   event: "update"|"end",
 *   priority: 5|10,
 *   timestamp: number,
 *   staleDate: number|undefined,
 *   dismissalDate: number|undefined,
 *   counts: {working: number, blocked: number, done: number},
 *   envelope: string,
 * }}
 */
export function validateActivity(body, nowSeconds) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "bad_json" };
  }
  const { token, env, event, priority, timestamp, stale_date, dismissal_date, counts, envelope } =
    body;
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
    return { error: "bad_token" };
  }
  if (env !== "production" && env !== "sandbox") {
    return { error: "bad_env" };
  }
  if (event !== "update" && event !== "end") {
    return { error: "bad_event" };
  }
  if (!Number.isInteger(priority) || (priority !== 5 && priority !== 10)) {
    return { error: "bad_priority" };
  }
  if (
    !Number.isInteger(timestamp) ||
    timestamp <= 0 ||
    timestamp < nowSeconds - TIMESTAMP_PAST_SECONDS ||
    timestamp > nowSeconds + TIMESTAMP_FUTURE_SECONDS
  ) {
    return { error: "bad_timestamp" };
  }
  if (stale_date !== undefined && (!Number.isInteger(stale_date) || stale_date <= timestamp)) {
    return { error: "bad_stale_date" };
  }
  if (dismissal_date !== undefined && (event !== "end" || !Number.isInteger(dismissal_date))) {
    return { error: "bad_dismissal_date" };
  }
  if (!validCounts(counts)) {
    return { error: "bad_counts" };
  }
  if (priority === 10 && counts.blocked < 1) {
    return { error: "bad_priority" };
  }
  if (typeof envelope !== "string" || envelope.length === 0) {
    return { error: "bad_envelope" };
  }
  if ("collapse" in body) {
    return { error: "bad_collapse" };
  }
  return {
    token,
    environment: env,
    event,
    priority,
    timestamp,
    staleDate: stale_date,
    dismissalDate: dismissal_date,
    counts: { working: counts.working, blocked: counts.blocked, done: counts.done },
    envelope,
  };
}

/**
 * Build the Live Activity APNs JSON body. The envelope string is embedded
 * as a JSON value without parsing so the relay never inspects ciphertext.
 */
export function buildLiveActivityApnsBody(activity) {
  const countsJson = JSON.stringify(activity.counts);
  let aps = `"timestamp":${activity.timestamp},"event":${JSON.stringify(activity.event)},"content-state":{"counts":${countsJson},"envelope":${activity.envelope}}`;
  if (activity.staleDate !== undefined) {
    aps += `,"stale-date":${activity.staleDate}`;
  }
  if (activity.dismissalDate !== undefined) {
    aps += `,"dismissal-date":${activity.dismissalDate}`;
  }
  return `{"aps":{${aps}}}`;
}

/**
 * Dispatch validation and APNs wire preparation for either an alert push
 * or a `kind: "liveactivity"` update/end request.
 */
export function prepareApnsRequest(parsed, topic, nowSeconds) {
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    parsed.kind === "liveactivity"
  ) {
    const activity = validateActivity(parsed, nowSeconds);
    if ("error" in activity) {
      return activity;
    }
    return {
      token: activity.token,
      environment: activity.environment,
      apnsBody: buildLiveActivityApnsBody(activity),
      apnsHeaders: {
        "apns-topic": `${topic}.push-type.liveactivity`,
        "apns-push-type": "liveactivity",
        "apns-priority": String(activity.priority),
        "content-type": "application/json",
      },
    };
  }

  const push = validatePush(parsed);
  if ("error" in push) {
    return push;
  }
  /** @type {Record<string, string>} */
  const apnsHeaders = {
    "apns-topic": topic,
    "apns-push-type": "alert",
    "apns-priority": "10",
    "content-type": "application/json",
  };
  if (push.collapse !== undefined) {
    apnsHeaders["apns-collapse-id"] = push.collapse;
  }
  return {
    token: push.token,
    environment: push.environment,
    apnsBody: JSON.stringify({
      aps: { alert: FALLBACK_ALERT, "mutable-content": 1 },
      envelope: push.envelope,
    }),
    apnsHeaders,
  };
}
