import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../src/campaignMigration.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
});
const { importLocalCampaigns } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

const campaign = (id, name = "Launch") => ({
  id,
  name,
  brand: "Noor",
  goal: "Awareness",
  budget: 100,
  spent: 0,
  start: "Jul 10",
  end: "Aug 10",
  status: "Planned",
  color: "#dfe5d8",
});
const setup = (records, existing = new Map(), overrides = {}) => {
  const storage = new MemoryStorage();
  storage.setItem("campaigns", JSON.stringify(records));
  const database = existing;
  const options = {
    storage,
    sourceKey: "campaigns",
    markerKey: "campaigns:migrated",
    backupKey: "campaigns:backup:v1",
    reportKey: "campaigns:report:v1",
    isRecord: (value) => value && typeof value.id !== "undefined" && typeof value.name === "string",
    targetId: (id) => `legacy-user-${id}`,
    getExisting: async (id) => database.get(id) ?? null,
    insertOne: async (row) => {
      if (database.has(row.id)) throw new Error("duplicate key");
      database.set(row.id, { id: row.id, record: row.record });
    },
    readBack: async (id) => database.get(id) ?? null,
    ...overrides,
  };
  return { storage, database, options };
};

test("imports a new ID and verifies the inserted row before marking complete", async () => {
  const { storage, database, options } = setup([campaign("1")]);
  const report = await importLocalCampaigns(options);
  assert.equal(report.items[0].status, "Imported successfully");
  assert.equal(database.size, 1);
  assert.equal(storage.getItem("campaigns:migrated"), "verified:v1");
  assert.ok(storage.getItem("campaigns"));
  assert.ok(storage.getItem("campaigns:backup:v1"));
});

test("duplicate ID with identical content is verified and not inserted twice", async () => {
  const record = campaign("1");
  const { storage, database, options } = setup([record], new Map([
    ["legacy-user-1", { id: "legacy-user-1", record: Object.fromEntries(Object.entries(record).filter(([key]) => key !== "id")) }],
  ]));
  const report = await importLocalCampaigns(options);
  assert.equal(report.items[0].status, "Already exists and verified identical");
  assert.equal(database.size, 1);
  assert.ok(storage.getItem("campaigns"));
});

test("duplicate ID with different content is a conflict and retains source", async () => {
  const { storage, database, options } = setup([campaign("1", "Local")], new Map([
    ["legacy-user-1", { id: "legacy-user-1", record: { ...campaign("1", "Remote"), id: undefined } }],
  ]));
  const report = await importLocalCampaigns(options);
  assert.equal(report.items[0].status, "Conflict — requires manual review");
  assert.equal(storage.getItem("campaigns:migrated"), null);
  assert.ok(storage.getItem("campaigns"));
  assert.equal(database.size, 1);
});

test("database read failure marks failed and preserves local source and backup", async () => {
  const { storage, options } = setup([campaign("1")], new Map(), {
    getExisting: async () => { throw new Error("network unavailable"); },
  });
  const report = await importLocalCampaigns(options);
  assert.equal(report.items[0].status, "Failed — retry required");
  assert.equal(storage.getItem("campaigns:migrated"), null);
  assert.ok(storage.getItem("campaigns"));
  assert.ok(storage.getItem("campaigns:backup:v1"));
});

test("partial failure preserves all local records and marks unprocessed records pending", async () => {
  const { storage, database, options } = setup([campaign("1"), campaign("2"), campaign("3")], new Map(), {
    getExisting: async (id) => {
      if (id === "legacy-user-2") throw new Error("temporary read failure");
      return database.get(id) ?? null;
    },
  });
  const originalInsert = options.insertOne;
  options.insertOne = async (row) => {
    if (row.id === "legacy-user-3") throw new Error("stop before third record");
    await originalInsert(row);
  };
  const report = await importLocalCampaigns(options);
  assert.deepEqual(report.items.map((item) => item.status), [
    "Imported successfully", "Failed — retry required", "Failed — retry required",
  ]);
  assert.equal(storage.getItem("campaigns:migrated"), null);
  assert.ok(storage.getItem("campaigns"));
  assert.equal(database.size, 1);
});

test("reload retries prior partial import and recognizes inserted rows idempotently", async () => {
  const { storage, database, options } = setup([campaign("1"), campaign("2")]);
  let failSecondOnce = true;
  const originalInsert = options.insertOne;
  options.insertOne = async (row) => {
    if (row.id === "legacy-user-2" && failSecondOnce) {
      failSecondOnce = false;
      throw new Error("temporary write failure");
    }
    await originalInsert(row);
  };
  const first = await importLocalCampaigns(options);
  assert.equal(first.items[0].status, "Imported successfully");
  assert.equal(storage.getItem("campaigns"), JSON.stringify([campaign("1"), campaign("2")]));

  const second = await importLocalCampaigns(options);
  assert.deepEqual(second.items.map((item) => item.status), [
    "Already exists and verified identical", "Imported successfully",
  ]);
  assert.equal(database.size, 2);
  assert.equal(storage.getItem("campaigns:migrated"), "verified:v1");
  assert.ok(storage.getItem("campaigns"));
});

test("reload after interruption during progress persistence re-verifies prior insert", async () => {
  const { storage, database, options } = setup([campaign("1"), campaign("2")]);
  const setItem = storage.setItem.bind(storage);
  let reportWrites = 0;
  storage.setItem = (key, value) => {
    if (key === "campaigns:report:v1" && ++reportWrites === 2) {
      throw new Error("simulated page interruption");
    }
    setItem(key, value);
  };
  await assert.rejects(importLocalCampaigns(options), /simulated page interruption/);
  assert.equal(database.size, 1);
  assert.ok(storage.getItem("campaigns"));
  assert.equal(storage.getItem("campaigns:migrated"), null);
  const interruptedReport = JSON.parse(storage.getItem("campaigns:report:v1"));
  assert.equal(interruptedReport.items[0].status, "Pending — not processed");

  storage.setItem = setItem;
  const resumed = await importLocalCampaigns(options);
  assert.deepEqual(resumed.items.map((item) => item.status), [
    "Already exists and verified identical", "Imported successfully",
  ]);
  assert.equal(database.size, 2);
  assert.equal(storage.getItem("campaigns:migrated"), "verified:v1");
  assert.ok(storage.getItem("campaigns"));
});

test("repeated completed import is a no-op", async () => {
  const { storage, database, options } = setup([campaign("1")]);
  await importLocalCampaigns(options);
  const again = await importLocalCampaigns(options);
  assert.equal(again, null);
  assert.equal(database.size, 1);
});

test("a legacy marker does not skip a still-present local source key", async () => {
  const { storage, database, options } = setup([campaign("1")]);
  storage.setItem("campaigns:migrated", "true");
  const report = await importLocalCampaigns(options);
  assert.equal(report.items[0].status, "Imported successfully");
  assert.equal(database.size, 1);
  assert.ok(storage.getItem("campaigns"));
});
