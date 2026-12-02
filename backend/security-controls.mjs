import { createHash } from "node:crypto";

async function callControl(env, fetchImpl, name, data, authorization) {
  const response = await fetchImpl(new URL(`/rest/v1/rpc/${name}`, env.SUPABASE_URL), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      "content-type": "application/json",
      ...(authorization && { authorization }),
    },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw new Error("Security control unavailable");
  const allowed = await response.json();
  if (typeof allowed !== "boolean") throw new Error("Invalid security control response");
  return allowed;
}

export function checkRateLimit(env, fetchImpl, authorization, bucket) {
  if (env.API_RATE_LIMIT_ENABLED !== "true") return Promise.resolve(true);
  return callControl(env, fetchImpl, "noor_api_rate_limit", { bucket_name: bucket }, authorization);
}

export function claimOAuthState(env, fetchImpl, platform, nonce) {
  if (!env.OAUTH_STATE_CLAIM_SECRET) return Promise.resolve(true);
  const digest = createHash("sha256").update(`${platform}:${nonce}`).digest("hex");
  return callControl(env, fetchImpl, "noor_claim_oauth_state", {
    digest, claim_secret: env.OAUTH_STATE_CLAIM_SECRET,
  });
}

export function configuredAppOrigin(env) {
  const fallback = env.NODE_ENV === "production" ? null : "http://localhost:5173";
  try {
    const value = env.APP_ORIGIN ?? fallback;
    const origin = new URL(value);
    const local = env.NODE_ENV !== "production" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
    return origin.origin === value && (origin.protocol === "https:" || (local && origin.protocol === "http:"))
      ? value : null;
  } catch {
    return null;
  }
}
