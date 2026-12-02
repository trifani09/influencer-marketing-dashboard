import test from "node:test";
import assert from "node:assert/strict";
import { createApiServer } from "./app.js";
import { createServer } from "node:http";
import { ProviderError } from "./providers.js";
import { createPlatformHandler } from "./vercel-handler.js";

async function withServer(options, run) {
  const server = createApiServer({
    authenticate: async () => ({ id: "fixture-user" }),
    ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(base);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}
const post = (base, url) =>
  fetch(`${base}/api/profiles/fetch`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture-user-token",
    },
    body: JSON.stringify({ url }),
  });

test("shared platform entry point serves legacy and protected versioned routes", async () => {
  const server = createServer(createPlatformHandler());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${origin}/api/config`)).status, 200);
    const response = await fetch(`${origin}/api/v1/auth/me`);
    assert.equal(response.status, 401);
    assert.ok(response.headers.get("x-request-id"));
    assert.equal((await response.json()).error.code, "AUTHENTICATION_REQUIRED");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("accepts valid Instagram and TikTok profile URLs and rejects unsupported links", async () => {
  const env = { PROFILE_PROVIDER: "mock", NODE_ENV: "test" };
  await withServer({ env }, async (base) => {
    const instagram = await post(
      base,
      "https://www.instagram.com/samplecreator/",
    );
    const tiktok = await post(base, "https://www.tiktok.com/@samplecreator");
    const reel = await post(base, "https://www.instagram.com/reel/abc123/");
    const other = await post(base, "https://example.com/@samplecreator");
    assert.equal(instagram.status, 200);
    assert.equal((await instagram.json()).profile.platform, "Instagram");
    assert.equal(tiktok.status, 200);
    assert.equal((await tiktok.json()).profile.platform, "TikTok");
    assert.equal(reel.status, 400);
    assert.equal(other.status, 400);
  });
});

test("reports missing provider credentials instead of fabricating a profile", async () => {
  await withServer({ env: { PROFILE_PROVIDER: "official" } }, async (base) => {
    const response = await post(base, "https://www.tiktok.com/@someone");
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.error.code, "SETUP_REQUIRED");
    assert.equal(body.profile, undefined);
  });
});

test("blocks profile requests when the user is not authenticated", async () => {
  await withServer(
    {
      authenticate: async () => {
        throw new ProviderError(
          "AUTHENTICATION_REQUIRED",
          "Sign in to use this feature.",
          401,
        );
      },
    },
    async (base) => {
      const response = await post(
        base,
        "https://www.instagram.com/samplecreator/",
      );
      const body = await response.json();
      assert.equal(response.status, 401);
      assert.equal(body.error.code, "AUTHENTICATION_REQUIRED");
    },
  );
});

test("returns account authorization URL when official API credentials exist but consent is missing", async () => {
  const states = new Map();
  const env = {
    PROFILE_PROVIDER: "official",
    TIKTOK_CLIENT_KEY: "test-client",
    TIKTOK_CLIENT_SECRET: "test-secret",
    TIKTOK_REDIRECT_URI: "https://app.test/api/oauth/tiktok/callback",
  };
  await withServer({ env, states }, async (base) => {
    const response = await post(base, "https://www.tiktok.com/@someone");
    const body = await response.json();
    assert.equal(response.status, 401);
    assert.equal(body.error.code, "AUTH_REQUIRED");
    const authorizationUrl = new URL(body.error.authorizationUrl);
    assert.equal(authorizationUrl.hostname, "www.tiktok.com");
    assert.ok(authorizationUrl.searchParams.get("state"));
    assert.equal(states.size, 1);
    assert.equal([...states.values()][0].userId, "fixture-user");
  });
});

test("validates signed OAuth state across separate stateless API instances", async () => {
  const env = {
    PROFILE_PROVIDER: "official",
    TIKTOK_CLIENT_KEY: "test-client",
    TIKTOK_CLIENT_SECRET: "test-secret",
    TIKTOK_REDIRECT_URI: "https://app.test/api/oauth/tiktok/callback",
    SUPABASE_URL: "https://supabase.example",
    SUPABASE_ANON_KEY: "fixture-public-key",
    OAUTH_STATE_CLAIM_SECRET: "fixture-secret-at-least-32-characters",
  };
  let state;
  await withServer(
    {
      env,
      statelessOAuth: true,
      profileFetcher: async () => {
        throw new ProviderError("AUTH_REQUIRED", "Authorize this account.", 401);
      },
    },
    async (base) => {
      const response = await post(base, "https://www.tiktok.com/@creator");
      const body = await response.json();
      assert.equal(response.status, 401);
      state = new URL(body.error.authorizationUrl).searchParams.get("state");
      assert.ok(state);
    },
  );

  const consumed = new Set();
  const callbackOptions = {
      env,
      statelessOAuth: true,
      fetchImpl: async (url, options) => {
        assert.equal(url.pathname, "/rest/v1/rpc/noor_claim_oauth_state");
        const { digest, claim_secret } = JSON.parse(options.body);
        assert.match(digest, /^[0-9a-f]{64}$/);
        assert.equal(claim_secret, env.OAUTH_STATE_CLAIM_SECRET);
        const firstUse = !consumed.has(digest);
        consumed.add(digest);
        return Response.json(firstUse);
      },
      authorizedFetcher: async () => ({ username: "creator" }),
  };
  await withServer(
    callbackOptions,
    async (base) => {
      const response = await fetch(
        `${base}/api/oauth/tiktok/callback?code=fixture-code&state=${encodeURIComponent(state)}`,
      );
      const body = await response.text();
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-security-policy"), /script-src 'nonce-/);
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      assert.match(body, /creator-profile-import/);
      assert.match(body, /"username":"creator"/);
    },
  );
  await withServer(callbackOptions, async (base) => {
    const response = await fetch(`${base}/api/oauth/tiktok/callback?code=another-code&state=${encodeURIComponent(state)}`);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "OAUTH_STATE_INVALID");
  });
});

test("rejects non-HTTPS public OAuth callback configuration", async () => {
  await withServer({ env: {
    NODE_ENV: "production",
    APP_ORIGIN: "https://app.test",
    TIKTOK_CLIENT_KEY: "fixture-client",
    TIKTOK_CLIENT_SECRET: "fixture-secret",
    TIKTOK_REDIRECT_URI: "http://app.test/api/oauth/tiktok/callback",
  } }, async (base) => {
    const response = await post(base, "https://www.tiktok.com/@creator");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, "SETUP_REQUIRED");
  });
});

test("rejects tampered stateless OAuth state", async () => {
  const env = {
    TIKTOK_CLIENT_SECRET: "test-secret",
  };
  await withServer(
    {
      env,
      statelessOAuth: true,
      authorizedFetcher: async () => ({ username: "creator" }),
    },
    async (base) => {
      const response = await fetch(
        `${base}/api/oauth/tiktok/callback?code=fixture-code&state=invalid.signature`,
      );
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.code, "OAUTH_STATE_INVALID");
    },
  );
});

test("returns provider authorization errors safely from the OAuth callback", async () => {
  const states = new Map([
    [
      "known-state",
      {
        platform: "Instagram",
        requested: {
          platform: "Instagram",
          username: "creator",
          profileUrl: "https://www.instagram.com/creator/",
        },
        createdAt: 100,
      },
    ],
  ]);
  await withServer(
    {
      env: { APP_ORIGIN: "http://localhost:5173" },
      states,
      clock: () => 101,
      authorizedFetcher: async () => {
        throw new ProviderError(
          "PROVIDER_AUTHORIZATION",
          "Instagram authorization failed or required scopes are missing.",
          403,
        );
      },
    },
    async (base) => {
      const response = await fetch(
        `${base}/api/oauth/instagram/callback?code=fixture-code&state=known-state`,
      );
      const body = await response.text();
      assert.equal(response.status, 200);
      assert.match(body, /creator-profile-import-error/);
      assert.match(
        body,
        /Instagram authorization failed or required scopes are missing/,
      );
      assert.equal(states.has("known-state"), false);
    },
  );
});

test("reports unavailable profiles and only returns known, labeled local fixtures", async () => {
  await withServer(
    { env: { PROFILE_PROVIDER: "mock", NODE_ENV: "test" } },
    async (base) => {
      const missing = await post(
        base,
        "https://www.tiktok.com/@unknowncreator",
      );
      assert.equal(missing.status, 404);
      assert.equal((await missing.json()).error.code, "PROFILE_UNAVAILABLE");
      const success = await post(base, "https://www.tiktok.com/@samplecreator");
      const profile = (await success.json()).profile;
      assert.equal(success.status, 200);
      assert.equal(profile.dataSource, "local-fixture");
      assert.equal(profile.provenance.profile, "provider");
      assert.match(profile.bio, /local fixture/i);
    },
  );
});
