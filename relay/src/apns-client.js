// APNs HTTP/2 forwarding and response normalization for the Push Relay.
//
// Pure Web Standard APIs only (Cloudflare Workers compatible, zero deps).

export const APNS_HOSTS = {
  production: "api.push.apple.com",
  sandbox: "api.sandbox.push.apple.com",
};

/**
 * Forward one prepared push payload to APNs and translate Apple's response
 * into the relay's JSON verdict shape.
 *
 * @param {{
 *   environment: "production"|"sandbox",
 *   token: string,
 *   jwt: string,
 *   apnsHeaders: Record<string, string>,
 *   apnsBody: string,
 * }} params
 * @returns {Promise<{status: number, body: Record<string, unknown>}>}
 */
export async function forwardToApns({ environment, token, jwt, apnsHeaders, apnsBody }) {
  const headers = {
    authorization: `bearer ${jwt}`,
    ...apnsHeaders,
  };

  let apnsResponse;
  try {
    apnsResponse = await fetch(`https://${APNS_HOSTS[environment]}/3/device/${token}`, {
      method: "POST",
      headers,
      body: apnsBody,
    });
  } catch {
    return { status: 502, body: { error: "apns_unreachable" } };
  }

  if (apnsResponse.status === 200) {
    return { status: 200, body: { apnsId: apnsResponse.headers.get("apns-id") } };
  }

  let detail = null;
  try {
    detail = await apnsResponse.json();
  } catch {
    // Non-JSON APNs body; relay the status alone.
  }
  /** @type {Record<string, unknown>} */
  const relayed = {
    reason: typeof detail?.reason === "string" ? detail.reason : null,
  };
  if (typeof detail?.timestamp === "number") {
    relayed.timestamp = detail.timestamp;
  }
  return { status: apnsResponse.status, body: relayed };
}
