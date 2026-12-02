import { createServer } from "node:http";
import {
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { authenticateRequest } from "./auth.js";
import { checkRateLimit, claimOAuthState, configuredAppOrigin } from "./security-controls.mjs";
import { parseProfileUrl, ProfileUrlError } from "./profile-url.js";
import {
  buildAuthorizationUrl,
  fetchAuthorizedProfile,
  fetchFromConfiguredProvider,
  getProviderStatus,
  platformConfigured,
  ProviderError,
} from "./providers.js";

const json = (res, status, data) => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(data));
};
const html = (res, content, nonce) => {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy":
      `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  res.end(content);
};
const oauthPopupResponse = (res, env, data) => {
  const origin = configuredAppOrigin(env);
  if (!origin) throw new ProviderError("SETUP_REQUIRED", "Configure the application origin.", 503);
  const targetOrigin = JSON.stringify(origin).replaceAll("<", "\\u003c");
  const nonce = randomBytes(18).toString("base64");
  const payload = JSON.stringify(data).replaceAll("<", "\\u003c");
  const message =
    data.type === "creator-profile-import"
      ? "Profile data received. You can close this window."
      : data.error?.message ||
        "Authorization could not be completed. Return to the dashboard and retry.";
  const visibleMessage = message.replace(/[&<>"']/g, (char) =>
    ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[char],
  );
  return html(
    res,
    `<!doctype html><meta charset="utf-8"><title>Social profile authorization</title><p>${visibleMessage}</p><script nonce="${nonce}">history.replaceState(null,'',location.pathname);if(window.opener){window.opener.postMessage(${payload},${targetOrigin});setTimeout(()=>window.close(),700)}</script>`,
    nonce,
  );
};
const addCorsHeaders = (req, res, env) => {
  const origin = req.headers.origin;
  const allowedOrigin = configuredAppOrigin(env);
  if (origin) res.setHeader("vary", "Origin");
  if (origin && origin === allowedOrigin) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader(
      "access-control-allow-headers",
      "content-type, authorization",
    );
    res.setHeader("access-control-max-age", "600");
    res.setHeader("vary", "Origin");
  }
};

async function readBody(req) {
  if (req.body !== undefined) {
    const body = req.body;
    const serialized =
      typeof body === "string" || Buffer.isBuffer(body)
        ? body
        : JSON.stringify(body);
    if (Buffer.byteLength(serialized || "") > 16_384)
      throw new ProviderError(
        "INVALID_REQUEST",
        "Request body is too large.",
        413,
      );
    if (body && typeof body === "object" && !Buffer.isBuffer(body))
      return body;
    try {
      return JSON.parse(serialized.toString());
    } catch {
      throw new ProviderError(
        "INVALID_REQUEST",
        "Send a valid JSON request body.",
        400,
      );
    }
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16_384)
      throw new ProviderError(
        "INVALID_REQUEST",
        "Request body is too large.",
        413,
      );
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ProviderError(
      "INVALID_REQUEST",
      "Send a valid JSON request body.",
      400,
    );
  }
}

function oauthStateSecret(platform, env) {
  return platform === "TikTok"
    ? env.TIKTOK_CLIENT_SECRET
    : env.INSTAGRAM_API_MODE === "instagram-login"
      ? env.INSTAGRAM_APP_SECRET
      : env.META_APP_SECRET;
}

function signOAuthState(entry, env) {
  const secret = oauthStateSecret(entry.platform, env);
  if (!secret)
    throw new ProviderError(
      "SETUP_REQUIRED",
      "The OAuth client secret is required to create a secure authorization request.",
      503,
    );
  const payload = Buffer.from(
    JSON.stringify({ ...entry, nonce: randomBytes(24).toString("hex") }),
  ).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  return `${payload}.${signature}`;
}

function verifyOAuthState(state, platform, env, now) {
  if (typeof state !== "string" || state.length > 4096) return null;
  const [payload, signature, extra] = state.split(".");
  if (!payload || !signature || extra) return null;
  let entry;
  try {
    entry = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const secret = oauthStateSecret(platform, env);
  if (!secret || typeof entry.platform !== "string" || entry.platform.toLowerCase() !== platform.toLowerCase())
    return null;
  const expected = createHmac("sha256", secret)
    .update(payload)
    .digest();
  let actual;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return null;
  if (
    !Number.isFinite(entry.createdAt) ||
    now - entry.createdAt > 600_000 ||
    entry.createdAt > now + 30_000 ||
    !entry.requested ||
    entry.requested.platform !== entry.platform ||
    typeof entry.requested.username !== "string" ||
    typeof entry.requested.profileUrl !== "string" ||
    typeof entry.userId !== "string" ||
    typeof entry.nonce !== "string" ||
    entry.nonce.length < 32
  )
    return null;
  return entry;
}

function validateCallbackConfiguration(platform, env) {
  const isTikTok = platform === "TikTok";
  const raw = isTikTok ? env.TIKTOK_REDIRECT_URI
    : env.INSTAGRAM_API_MODE === "instagram-login" ? env.INSTAGRAM_REDIRECT_URI : env.META_REDIRECT_URI;
  try {
    const callback = new URL(raw);
    const local = env.NODE_ENV !== "production" && ["localhost", "127.0.0.1", "[::1]"].includes(callback.hostname);
    const expectedPath = `/api/oauth/${platform.toLowerCase()}/callback`;
    if ((callback.protocol !== "https:" && !(local && callback.protocol === "http:"))
      || callback.username || callback.password || callback.search || callback.hash
      || callback.pathname !== expectedPath || (env.API_ORIGIN && callback.origin !== env.API_ORIGIN)
      || !configuredAppOrigin(env)) throw new Error("Invalid callback configuration");
  } catch {
    throw new ProviderError("SETUP_REQUIRED", "Configure the application origin and registered OAuth callback.", 503);
  }
}

export function createApiHandler({
  env = process.env,
  fetchImpl = fetch,
  clock = () => Date.now(),
  states = new Map(),
  statelessOAuth = false,
  profileFetcher = fetchFromConfiguredProvider,
  authorizedFetcher = fetchAuthorizedProfile,
  authenticate = authenticateRequest,
} = {}) {
  const requests = new Map();
  const limitRequest = (req) => {
    const key = req.socket?.remoteAddress || "unknown";
    const now = clock();
    if (requests.size >= 1024) {
      for (const [address, attempts] of requests) {
        if (attempts.at(-1) <= now - 60_000) requests.delete(address);
      }
      if (requests.size >= 1024 && !requests.has(key)) return false;
    }
    const recent = (requests.get(key) || []).filter(
      (time) => now - time < 60_000,
    );
    if (recent.length >= 30) return false;
    recent.push(now);
    requests.set(key, recent);
    return true;
  };
  return async (req, res) => {
    addCorsHeaders(req, res, env);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }
    let url;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      return json(res, 400, { error: { code: "INVALID_REQUEST", message: "Invalid request URL." } });
    }
    if (!url.pathname.startsWith("/api/"))
      return json(res, 404, {
        error: { code: "NOT_FOUND", message: "Route not found." },
      });
    if (!limitRequest(req))
      return json(res, 429, {
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests. Wait a minute and retry.",
        },
      });
    try {
      if (req.method === "GET" && url.pathname === "/api/config")
        return json(res, 200, getProviderStatus(env));
      if (req.method === "POST" && url.pathname === "/api/profiles/fetch") {
        req.authUser = await authenticate(req, env, fetchImpl);
        let allowed;
        try {
          allowed = await checkRateLimit(env, fetchImpl, req.headers.authorization, "profile");
        } catch {
          throw new ProviderError("SECURITY_CONTROL_UNAVAILABLE", "Try again shortly.", 503);
        }
        if (!allowed) {
          res.setHeader("retry-after", "60");
          throw new ProviderError("RATE_LIMITED", "Too many profile requests.", 429);
        }
        const body = await readBody(req);
        if (typeof body?.url !== "string")
          throw new ProviderError(
            "INVALID_PROFILE_URL",
            "Enter a TikTok or Instagram profile URL.",
            400,
          );
        const requested = parseProfileUrl(body.url);
        try {
          const profile = await profileFetcher(requested.profileUrl, {
            env,
            fetchImpl,
          });
          return json(res, 200, { profile });
        } catch (error) {
          if (
            error.code === "AUTH_REQUIRED" &&
            platformConfigured(requested.platform, env) &&
            (env.PROFILE_PROVIDER || "official") === "official"
          ) {
            validateCallbackConfiguration(requested.platform, env);
            const entry = {
              requested,
              createdAt: clock(),
              platform: requested.platform,
              userId: req.authUser.id,
            };
            const state = statelessOAuth
              ? signOAuthState(entry, env)
              : randomBytes(24).toString("hex");
            if (!statelessOAuth) {
              for (const [key, value] of states) {
                if (clock() - value.createdAt > 600_000) states.delete(key);
              }
              if (states.size >= 1024) throw new ProviderError("RATE_LIMITED", "Too many pending authorizations.", 429);
              states.set(state, entry);
            }
            return json(res, error.status || 401, {
              error: {
                code: error.code,
                message: error.message,
                authorizationUrl: buildAuthorizationUrl(
                  requested.platform,
                  requested,
                  state,
                  env,
                ),
              },
            });
          }
          throw error;
        }
      }
      const oauthCallback = url.pathname.match(
        /^\/api\/oauth\/(tiktok|instagram)\/callback$/,
      );
      if (req.method === "GET" && oauthCallback) {
        const state = url.searchParams.get("state");
        const platform =
          oauthCallback[1] === "tiktok" ? "TikTok" : "Instagram";
        const entry = statelessOAuth
          ? verifyOAuthState(state, platform, env, clock())
          : state && states.get(state);
        if (state && !statelessOAuth) states.delete(state);
        if (
          !entry ||
          entry.platform.toLowerCase() !== oauthCallback[1] ||
          clock() - entry.createdAt > 600_000
        )
          throw new ProviderError(
            "OAUTH_STATE_INVALID",
            "This authorization request expired. Start again from the dashboard.",
            400,
          );
        if (statelessOAuth && env.OAUTH_STATE_CLAIM_SECRET) {
          let claimed;
          try {
            claimed = await claimOAuthState(env, fetchImpl, platform, entry.nonce);
          } catch {
            throw new ProviderError("SECURITY_CONTROL_UNAVAILABLE", "Start authorization again shortly.", 503);
          }
          if (!claimed) throw new ProviderError("OAUTH_STATE_INVALID", "Start authorization again.", 400);
        }
        if (url.searchParams.has("error") || !url.searchParams.has("code"))
          return oauthPopupResponse(res, env, {
            type: "creator-profile-import-error",
            error: {
              code: "PROVIDER_AUTHORIZATION",
              message:
                "Account authorization was declined or could not be completed.",
            },
          });
        try {
          const profile = await authorizedFetcher(
            entry.platform,
            entry.requested,
            url.searchParams.get("code"),
            { env, fetchImpl },
          );
          return oauthPopupResponse(res, env, {
            type: "creator-profile-import",
            profile,
          });
        } catch (error) {
          const known =
            error instanceof ProviderError
              ? error
              : new ProviderError(
                  "PROVIDER_ERROR",
                  "The social platform could not return this profile.",
                  502,
                );
          return oauthPopupResponse(res, env, {
            type: "creator-profile-import-error",
            error: { code: known.code, message: known.message },
          });
        }
      }
      return json(res, 404, {
        error: { code: "NOT_FOUND", message: "Route not found." },
      });
    } catch (error) {
      if (error instanceof ProfileUrlError)
        return json(res, 400, {
          error: { code: error.code, message: error.message },
        });
      if (error instanceof ProviderError)
        return json(res, error.status, {
          error: {
            code: error.code,
            message: error.message,
            retryable: [
              "RATE_LIMITED",
              "PROVIDER_TIMEOUT",
              "PROVIDER_UNAVAILABLE",
            ].includes(error.code),
          },
        });
      console.error("[profile-api]", error?.name || "Error");
      return json(res, 500, {
        error: {
          code: "INTERNAL_ERROR",
          message:
            "The profile request failed unexpectedly. Retry or contact your administrator.",
        },
      });
    }
  };
}

export function createApiServer(options = {}) {
  return createServer(createApiHandler(options));
}
