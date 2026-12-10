import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

async function loadSource(file) {
  const source = await readFile(new URL(`../src/${file}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
}

const { resolveRoute } = await loadSource("routes");
const { createApiClient } = await loadSource("api");
const me = "/api/v1/auth/me";

test("direct links resolve only within the signed-in role", () => {
  assert.deepEqual(resolveRoute("/admin/campaigns", "admin"), { kind: "admin", page: "Campaigns" });
  assert.equal(resolveRoute("/creator/profile", "creator").kind, "creator");
  assert.equal(resolveRoute("/admin/campaigns", "creator").kind, "forbidden");
  assert.equal(resolveRoute("/creator/profile", "admin").kind, "forbidden");
  assert.deepEqual(resolveRoute("/admin/open-campaigns", "admin"), { kind: "admin", page: "OpenCampaigns" });
  assert.equal(resolveRoute("/admin/open-campaigns", "creator").kind, "forbidden");
  assert.deepEqual(resolveRoute("/creator/campaigns/spring%20sale", "creator"), { kind: "campaigns", id: "spring%20sale" });
  assert.equal(resolveRoute("/creator/campaigns/spring", "admin").kind, "forbidden");
  assert.equal(resolveRoute("/creator/missing", "creator").kind, "not-found");
  assert.equal(resolveRoute("//external.example", "creator").kind, "not-found");
});

test("missing session fails before sending a request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  const request = createApiClient("", async () => undefined, async () => undefined);
  await assert.rejects(request(me), { status: 401 });
  assert.equal(fetch.mock.callCount(), 0);
});

test("expired token is refreshed once and retry uses the new bearer token", async (t) => {
  const tokens = [];
  t.mock.method(globalThis, "fetch", async (_, options) => {
    tokens.push(options.headers.Authorization);
    return tokens.length === 1 ? Response.json({}, { status: 401 })
      : Response.json({ data: { id: "creator-id", role: "creator" } });
  });
  const request = createApiClient("", async () => "expired", async () => "fresh");
  assert.equal((await request(me)).data.role, "creator");
  assert.deepEqual(tokens, ["Bearer expired", "Bearer fresh"]);
});

test("persistent 401 and 403 are normalized, and 403 does not refresh", async (t) => {
  let status = 401;
  let refreshes = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: { code: "DENIED" } }, { status }));
  const request = createApiClient("", async () => "token", async () => {
    refreshes++;
    return "new-token";
  });
  await assert.rejects(request(me), { status: 401, code: "DENIED" });
  status = 403;
  await assert.rejects(request(me), { status: 403, code: "DENIED" });
  assert.equal(refreshes, 1);
});
