export type CampaignImportStatus =
  | "Imported successfully"
  | "Already exists and verified identical"
  | "Conflict — requires manual review"
  | "Failed — retry required"
  | "Pending — not processed";

export type CampaignImportRecord = {
  id: string;
  record: Record<string, unknown>;
};

export type CampaignImportItem = {
  sourceId: string;
  targetId: string;
  status: CampaignImportStatus;
  reason?: string;
};

export type CampaignImportReport = {
  version: 1;
  backupKey: string;
  updatedAt: string;
  items: CampaignImportItem[];
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;
type ExistingRow = { id: string; record: Record<string, unknown> } | null;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

export function campaignRecordsEqual(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): boolean {
  return canonical(left) === canonical(right);
}

export async function importLocalCampaigns<T extends { id: string | number }>(options: {
  storage: StorageLike;
  sourceKey: string;
  markerKey: string;
  backupKey: string;
  reportKey: string;
  isRecord: (value: unknown) => value is T;
  getExisting: (id: string) => Promise<ExistingRow>;
  insertOne: (row: CampaignImportRecord) => Promise<void>;
  readBack: (id: string) => Promise<ExistingRow>;
  targetId: (id: string | number) => string;
}): Promise<CampaignImportReport | null> {
  const { storage } = options;
  const source = storage.getItem(options.sourceKey);
  // The old implementation used `true` before deleting the source. Reconcile
  // such a leftover key; only this version's completion marker is authoritative.
  if (storage.getItem(options.markerKey) === "verified:v1") return null;
  if (source === null) {
    storage.setItem(options.markerKey, "verified:v1");
    return null;
  }

  // Retain an immutable local backup before parsing or making any database request.
  if (storage.getItem(options.backupKey) === null) {
    storage.setItem(options.backupKey, JSON.stringify({ backedUpAt: new Date().toISOString(), raw: source }));
  }
  const parsed: unknown = JSON.parse(source);
  if (!Array.isArray(parsed) || !parsed.every(options.isRecord)) {
    throw new Error(`Local campaign backup is preserved at ${options.backupKey}; data format needs manual review.`);
  }

  const items: CampaignImportItem[] = parsed.map((campaign) => ({
    sourceId: String(campaign.id),
    targetId: options.targetId(campaign.id),
    status: "Pending — not processed",
  }));
  const report: CampaignImportReport = {
    version: 1,
    backupKey: options.backupKey,
    updatedAt: new Date().toISOString(),
    items,
  };
  const saveProgress = () => {
    report.updatedAt = new Date().toISOString();
    storage.setItem(options.reportKey, JSON.stringify(report));
  };
  saveProgress();

  for (let index = 0; index < parsed.length; index++) {
    const campaign = parsed[index];
    const item = items[index];
    const { id: _legacyId, ...record } = campaign;
    const desired = { id: item.targetId, record };
    try {
      const existing = await options.getExisting(item.targetId);
      if (existing) {
        item.status = campaignRecordsEqual(existing.record, record)
          ? "Already exists and verified identical"
          : "Conflict — requires manual review";
        if (item.status.startsWith("Conflict")) item.reason = "Database row with this ID has different campaign fields; no overwrite was attempted.";
      } else {
        try {
          await options.insertOne(desired);
        } catch (error) {
          // A concurrent insert can win after the initial read. Re-read and compare;
          // never convert a uniqueness conflict into an overwrite.
          const afterInsertError = await options.getExisting(item.targetId).catch(() => null);
          if (afterInsertError) {
            item.status = campaignRecordsEqual(afterInsertError.record, record)
              ? "Already exists and verified identical"
              : "Conflict — requires manual review";
            if (item.status.startsWith("Conflict")) item.reason = "Concurrent database row differs; no overwrite was attempted.";
          } else {
            throw error;
          }
        }
        if (item.status === "Pending — not processed") {
          const verified = await options.readBack(item.targetId);
          if (!verified) throw new Error("Inserted row was not returned during verification.");
          if (!campaignRecordsEqual(verified.record, record)) {
            item.status = "Conflict — requires manual review";
            item.reason = "Inserted row did not match the local record during read-back verification.";
          } else {
            item.status = "Imported successfully";
          }
        }
      }
    } catch (error) {
      item.status = "Failed — retry required";
      item.reason = error instanceof Error ? error.message : "Database request failed.";
    }
    saveProgress();
  }

  const complete = items.every((item) =>
    item.status === "Imported successfully" || item.status === "Already exists and verified identical");
  if (complete) {
    // Marker comes only after every row was compared or inserted and read back.
    storage.setItem(options.markerKey, "verified:v1");
    // Retain original local data and immutable backup for the entire transition.
  }
  return report;
}
