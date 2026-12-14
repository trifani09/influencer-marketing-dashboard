import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Command,
  Download,
  Ellipsis,
  Filter,
  Gauge,
  Heart,
  Instagram,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Target,
  Users,
  UserRound,
  Video,
  X,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import ProfileImport from "./ProfileImport";
import UserRoleManager from "./UserRoleManager";
import { importLocalCampaigns } from "./campaignMigration";
import type { ImportedProfile } from "./profileTypes";
import { compactCount } from "./formatters";
import { supabaseClient, useAuth } from "./Auth";
import type { AdminPage, UserRole } from "./routes";

type Influencer = {
  id: number;
  name: string;
  handle: string;
  platform: string;
  niche: string;
  country: string;
  followers: number;
  views: number;
  engagement: number;
  price: number;
  email: string;
  color: string;
  initials: string;
  status: string;
  externalProfile?: ImportedProfile;
  notes?: string;
  campaignIds?: Array<string | number>;
};
type CreatorViewMetrics = {
  totalViews: number | null;
  averageViews: number | null;
};
type CpmIndicator =
  | "Sangat Bagus"
  | "Bagus"
  | "Perlu di pertimbangkan"
  | "Buruk"
  | "Sangat Buruk";
type Campaign = {
  id: string;
  name: string;
  brand: string;
  goal: string;
  budget: number | null;
  spent: number;
  start: string;
  end: string;
  status: string;
  color: string;
};
type LegacyCampaign = Omit<Campaign, "id"> & {
  id: number | string;
};
const starterHandles = new Set([
  "@sofialaurent",
  "@marcuscreates",
  "@amara.studio",
  "@diegorivera",
  "@hanakim.daily",
  "@livbyolivia",
  "@ravi.eats",
  "@lenafischer",
]);
const trends = [
  { month: "Jan", reach: 38, engagement: 31 },
  { month: "Feb", reach: 48, engagement: 39 },
  { month: "Mar", reach: 42, engagement: 34 },
  { month: "Apr", reach: 58, engagement: 45 },
  { month: "May", reach: 53, engagement: 41 },
  { month: "Jun", reach: 72, engagement: 54 },
  { month: "Jul", reach: 65, engagement: 51 },
  { month: "Aug", reach: 84, engagement: 65 },
  { month: "Sep", reach: 76, engagement: 59 },
  { month: "Oct", reach: 93, engagement: 72 },
  { month: "Nov", reach: 87, engagement: 68 },
  { month: "Dec", reach: 100, engagement: 81 },
];
const nav = [
  { label: "Dashboard", page: "Overview", icon: LayoutDashboard },
  { label: "Influencers", page: "Influencers", icon: Users },
  { label: "Campaigns", page: "Campaigns", icon: Target },
  { label: "Public Campaigns", page: "OpenCampaigns", icon: Target },
  { label: "Calculator", page: "Calculator", icon: Gauge },
] as const;
const money = (n: number) => "$" + n.toLocaleString("en-US");
const rateCardMoney = (n: number) =>
  new Intl.NumberFormat("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  }).format(n);
const normalizedHandle = (handle: string) =>
  handle.trim().replace(/^@/, "").toLowerCase();
function migratedCampaignId(id: string | number, userId: string) {
  const legacyId = String(id);
  if (legacyId.startsWith("legacy-")) return legacyId;
  return `legacy-${userId}-${legacyId}`;
}
function isSampleCampaignId(id: string | number) {
  const legacyId = String(id);
  return /^starter-[1-4]$/.test(legacyId) || /^[1-4]$/.test(legacyId);
}
function isCampaignRecord(value: unknown): value is Omit<Campaign, "id"> {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.name === "string" &&
    typeof record.brand === "string" &&
    typeof record.goal === "string" &&
    (typeof record.budget === "number" || record.budget === null) &&
    typeof record.spent === "number" &&
    typeof record.start === "string" &&
    typeof record.end === "string" &&
    typeof record.status === "string" &&
    typeof record.color === "string"
  );
}
function isLegacyCampaign(value: unknown): value is LegacyCampaign {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    (typeof record.id === "number" || typeof record.id === "string") &&
    isCampaignRecord(record)
  );
}
function fromCampaignRecordRow(value: unknown): Campaign {
  if (typeof value !== "object" || value === null)
    throw new Error("The shared campaign database returned an invalid row.");
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id || !isCampaignRecord(row.record))
    throw new Error(
      "The shared campaign database returned invalid campaign data.",
    );
  return { ...row.record, id: row.id };
}
function creatorIsInCampaign(person: Influencer, campaignId: string) {
  return person.campaignIds?.some((id) => String(id) === campaignId) ?? false;
}
function campaignBudgetUtilization(campaign: Campaign) {
  return campaign.budget !== null && campaign.budget > 0
    ? Math.round((campaign.spent / campaign.budget) * 100)
    : null;
}
function campaignSchedule(campaign: Campaign) {
  if (!campaign.start || !campaign.end) return "Jadwal belum ditentukan";
  return campaign.start === campaign.end
    ? campaign.start
    : `${campaign.start} – ${campaign.end}`;
}
function isInfluencerRecord(value: unknown): value is Omit<Influencer, "id"> {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.name === "string" &&
    typeof record.handle === "string" &&
    typeof record.platform === "string" &&
    typeof record.price === "number"
  );
}
function isLegacyInfluencer(value: unknown): value is Influencer {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return Number.isSafeInteger(record.id) && isInfluencerRecord(record);
}
function fromCreatorRecordRow(value: unknown): Influencer {
  if (typeof value !== "object" || value === null)
    throw new Error("The shared creator database returned an invalid row.");
  const row = value as Record<string, unknown>;
  const id = Number(row.id);
  if (!Number.isSafeInteger(id) || id < 1 || !isInfluencerRecord(row.record))
    throw new Error(
      "The shared creator database returned invalid creator data.",
    );
  return { ...row.record, id };
}
function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  )
    return error.message;
  return "An unexpected shared database error occurred.";
}
function toCreatorRecordPayload(person: Influencer, id?: number) {
  const { id: _localId, ...record } = person;
  return {
    ...(id === undefined ? {} : { id }),
    platform: person.platform,
    handle_key: normalizedHandle(person.handle),
    record,
    updated_at: new Date().toISOString(),
  };
}
function creatorViewMetrics(person: Influencer): CreatorViewMetrics {
  const recentViews = (person.externalProfile?.recentContent || [])
    .filter(
      (item) =>
        item.mediaType?.toUpperCase() === "VIDEO" && item.views !== null,
    )
    .sort((left, right) => {
      const leftTime = Date.parse(left.publishedAt || "");
      const rightTime = Date.parse(right.publishedAt || "");
      return (
        (Number.isFinite(rightTime) ? rightTime : 0) -
        (Number.isFinite(leftTime) ? leftTime : 0)
      );
    })
    .slice(0, 7)
    .flatMap((item) => (item.views === null ? [] : [item.views]));
  if (!recentViews.length) return { totalViews: null, averageViews: null };
  const totalViews = recentViews.reduce((sum, views) => sum + views, 0);
  return { totalViews, averageViews: totalViews / recentViews.length };
}
function creatorCpm(person: Influencer) {
  const { averageViews } = creatorViewMetrics(person);
  return person.price > 0 && averageViews && averageViews > 0
    ? (person.price / averageViews) * 1000
    : null;
}
function cpmIndicator(cpm: number | null): CpmIndicator | null {
  if (cpm === null) return null;
  if (cpm < 10_000) return "Sangat Bagus";
  if (cpm < 20_000) return "Bagus";
  if (cpm < 30_000) return "Perlu di pertimbangkan";
  if (cpm < 50_000) return "Buruk";
  return "Sangat Buruk";
}
function contractDecision(indicator: CpmIndicator | null) {
  return indicator === null
    ? "—"
    : indicator === "Sangat Bagus" || indicator === "Bagus"
      ? "Yes"
      : "No";
}
function contractDecisionTone(indicator: CpmIndicator | null) {
  return indicator === null
    ? "empty"
    : indicator === "Sangat Bagus" || indicator === "Bagus"
      ? "yes"
      : "no";
}
function cpmIndicatorTone(indicator: CpmIndicator | null) {
  switch (indicator) {
    case "Sangat Bagus":
      return "very-good";
    case "Bagus":
      return "good";
    case "Perlu di pertimbangkan":
      return "consider";
    case "Buruk":
      return "poor";
    case "Sangat Buruk":
      return "very-poor";
    default:
      return "empty";
  }
}
const followerMetric = (p: Influencer) =>
  p.externalProfile ? p.externalProfile.followerCount : p.followers;
const engagementMetric = (p: Influencer) =>
  p.externalProfile ? p.externalProfile.engagementRate : p.engagement;
const viewsMetric = (p: Influencer) => {
  const { averageViews } = creatorViewMetrics(p);
  return averageViews === null ? null : Math.round(averageViews);
};
const displayMetric = (
  value: number | null,
  formatter: (n: number) => string,
) => (value === null ? "—" : formatter(value));
const engagementSampleCount = (profile: ImportedProfile) =>
  profile.engagementSampleCount ??
  profile.recentContent.filter(
    (item) => item.likes !== null && item.comments !== null,
  ).length;
function Avatar({ p, size = 40 }: { p: Influencer; size?: number }) {
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        background: p.color,
        fontSize: size * 0.3,
      }}
    >
      {p.externalProfile?.profilePictureUrl ? (
        <img src={p.externalProfile.profilePictureUrl} alt="" />
      ) : (
        p.initials
      )}
    </span>
  );
}
function App({ page, userRole, setPage }: { page: AdminPage; userRole: UserRole; setPage: (page: AdminPage) => void }) {
  const { user, signOut } = useAuth();
  const peopleStorageKey = `creatorly-people:${user.id}`;
  const campaignsStorageKey = `creatorly-campaigns:${user.id}`;
  const [people, setPeople] = useState<Influencer[]>([]);
  const [peopleLoading, setPeopleLoading] = useState(true);
  const [peopleError, setPeopleError] = useState("");
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [campaignsLoading, setCampaignsLoading] = useState(true);
  const [campaignsError, setCampaignsError] = useState("");
  const [campaignImportMessage, setCampaignImportMessage] = useState("");
  const [campaignBackupAvailable, setCampaignBackupAvailable] = useState(false);
  const [campaignMigrationPending, setCampaignMigrationPending] = useState(false);
  const [campaignImportRunning, setCampaignImportRunning] = useState(false);
  const [query, setQuery] = useState(""),
    [platform, setPlatform] = useState("All platforms"),
    [modal, setModal] = useState(""),
    [selected, setSelected] = useState<Influencer | null>(null),
    [selectedCampaign, setSelectedCampaign] = useState<Campaign | null>(null),
    [editingCampaignFor, setEditingCampaignFor] = useState<Campaign | null>(
      null,
    ),
    [campaignAssignmentFor, setCampaignAssignmentFor] =
      useState<Influencer | null>(null),
    [campaignChoice, setCampaignChoice] = useState(""),
    [savingCampaign, setSavingCampaign] = useState(false),
    [savingAssignment, setSavingAssignment] = useState(false),
    [mobileOpen, setMobileOpen] = useState(false),
    [accountMenuOpen, setAccountMenuOpen] = useState(false),
    [accountProfileOpen, setAccountProfileOpen] = useState(false),
    [editingRateCardFor, setEditingRateCardFor] = useState<Influencer | null>(
      null,
    ),
    [rateCardInput, setRateCardInput] = useState(""),
    [savingCreator, setSavingCreator] = useState(false),
    [notice, setNotice] = useState(""),
    [analysisQuery, setAnalysisQuery] = useState(""),
    [analysisProfile, setAnalysisProfile] = useState<ImportedProfile | null>(
      null,
    ),
    [analyzeOnly, setAnalyzeOnly] = useState(false),
    [refreshTarget, setRefreshTarget] = useState<number | null>(null),
    [refreshUrl, setRefreshUrl] = useState("");
  const [calc, setCalc] = useState({
    followers: "25000",
    likes: "1840",
    comments: "96",
    shares: "0",
    views: "0",
    includeShares: false,
  });
  useEffect(() => {
    let active = true;
    async function loadSharedCampaigns() {
      setCampaignsLoading(true);
      setCampaignsError("");
      try {
        if (!supabaseClient)
          throw new Error(
            "Supabase is not configured for shared campaign data.",
          );
        const client = supabaseClient;
        const migrationKey = `creatorly-campaigns-migrated:${user.id}`;
        if (localStorage.getItem(migrationKey) !== "verified:v1") {
          const localSource = localStorage.getItem(campaignsStorageKey);
          if (localSource !== null) {
            const backupKey = `${campaignsStorageKey}:backup:v1`;
            if (localStorage.getItem(backupKey) === null) {
              localStorage.setItem(backupKey, JSON.stringify({ backedUpAt: new Date().toISOString(), raw: localSource }));
            }
            if (active) {
              setCampaignBackupAvailable(true);
              setCampaignMigrationPending(true);
              setCampaignImportMessage("Export a local backup before importing these campaigns. No local data will be removed.");
            }
          } else {
            localStorage.setItem(migrationKey, "verified:v1");
          }
        }
        const { data, error } = await client
          .from("shared_campaign_records")
          .select("id, record")
          .order("updated_at", { ascending: false });
        if (error) throw error;
        const loaded = (data || []).map(fromCampaignRecordRow);
        if (active) setCampaigns(loaded);
      } catch (error) {
        if (active) {
          setCampaignsError(errorMessage(error));
          const backupAvailable = localStorage.getItem(`${campaignsStorageKey}:backup:v1`) !== null
            || localStorage.getItem(campaignsStorageKey) !== null;
          if (backupAvailable) {
            setCampaignBackupAvailable(true);
            setCampaignImportMessage("Campaign import stopped before completion. Export the retained local data and backup before retrying.");
          }
        }
      } finally {
        if (active) setCampaignsLoading(false);
      }
    }
    void loadSharedCampaigns();
    return () => {
      active = false;
    };
  }, [campaignsStorageKey, user.id]);
  useEffect(() => {
    let active = true;
    async function loadSharedCreators() {
      setPeopleLoading(true);
      setPeopleError("");
      try {
        if (!supabaseClient)
          throw new Error(
            "Supabase is not configured for shared creator data.",
          );
        const migrationKey = `creatorly-people-migrated:${user.id}`;
        if (localStorage.getItem(migrationKey) !== "true") {
          const legacyValue = localStorage.getItem(peopleStorageKey);
          if (legacyValue) {
            const parsed: unknown = JSON.parse(legacyValue);
            if (!Array.isArray(parsed) || !parsed.every(isLegacyInfluencer))
              throw new Error(
                "Some locally saved creator records could not be migrated. Keep this browser data and contact support.",
              );
            const legacyPeople = (parsed as Influencer[])
              .filter(
                (person) =>
                  person.externalProfile ||
                  !starterHandles.has(person.handle.toLowerCase()),
              )
              .map((person) => ({
                ...person,
                campaignIds: person.campaignIds
                  ?.filter((id) => !isSampleCampaignId(id))
                  .map((id) => migratedCampaignId(id, user.id)),
              }));
            if (legacyPeople.length) {
              const { error } = await supabaseClient
                .from("shared_creator_records")
                .upsert(
                  legacyPeople.map((person) => toCreatorRecordPayload(person)),
                  {
                    onConflict: "platform,handle_key",
                    ignoreDuplicates: true,
                  },
                );
              if (error) throw error;
            }
          }
          localStorage.setItem(migrationKey, "true");
          localStorage.removeItem(peopleStorageKey);
        }
        const { data, error } = await supabaseClient
          .from("shared_creator_records")
          .select("id, record")
          .order("updated_at", { ascending: false });
        if (error) throw error;
        const loaded = (data || []).map(fromCreatorRecordRow);
        if (active) setPeople(loaded);
      } catch (error) {
        if (active) setPeopleError(errorMessage(error));
      } finally {
        if (active) setPeopleLoading(false);
      }
    }
    void loadSharedCreators();
    return () => {
      active = false;
    };
  }, [peopleStorageKey, user.id]);
  const filtered = useMemo(
    () =>
      people.filter(
        (p) =>
          (p.name.toLowerCase().includes(query.toLowerCase()) ||
            p.handle.toLowerCase().includes(query.toLowerCase()) ||
            p.niche.toLowerCase().includes(query.toLowerCase())) &&
          (platform === "All platforms" || p.platform === platform),
      ),
    [people, query, platform],
  );
  const followers = people.reduce((s, p) => s + (followerMetric(p) || 0), 0),
    engagements = people
      .map(engagementMetric)
      .filter((value): value is number => value !== null),
    avgEng = engagements.reduce((s, n) => s + n, 0) / (engagements.length || 1),
    budget = campaigns.reduce((s, c) => s + (c.budget ?? 0), 0),
    views = people.reduce((s, p) => s + (viewsMetric(p) || 0), 0);
  async function persistCreator(person: Influencer, existingId?: number) {
    if (!supabaseClient)
      throw new Error("Supabase is not configured for shared creator data.");
    const { data, error } = await supabaseClient
      .from("shared_creator_records")
      .upsert(toCreatorRecordPayload(person, existingId), {
        onConflict: existingId === undefined ? "platform,handle_key" : "id",
      })
      .select("id, record")
      .single();
    if (error) throw error;
    if (!data) throw new Error("Supabase did not return the saved creator.");
    const saved = fromCreatorRecordRow(data);
    setPeople((current) => {
      const key = normalizedHandle(saved.handle);
      const matchingIndex = current.findIndex(
        (item) =>
          item.id === (existingId ?? saved.id) ||
          (item.platform === saved.platform &&
            normalizedHandle(item.handle) === key),
      );
      if (matchingIndex < 0) return [saved, ...current];
      return current.map((item, index) =>
        index === matchingIndex ? saved : item,
      );
    });
    return saved;
  }
  async function persistCampaign(campaign: Campaign) {
    if (!supabaseClient)
      throw new Error("Supabase is not configured for shared campaign data.");
    const { id, ...record } = campaign;
    const query = editingCampaignFor?.id === id
      ? supabaseClient.from("shared_campaign_records")
        .update({ record, updated_at: new Date().toISOString() }).eq("id", id)
      : supabaseClient.from("shared_campaign_records")
        .insert({ id, record, updated_at: new Date().toISOString() });
    const { data, error } = await query.select("id, record").single();
    if (error) throw error;
    if (!data) throw new Error("Supabase did not return the saved campaign.");
    const saved = fromCampaignRecordRow(data);
    setCampaigns((current) => [
      saved,
      ...current.filter((item) => item.id !== saved.id),
    ]);
    return saved;
  }
  async function runCampaignImport() {
    if (!supabaseClient) return;
    setCampaignImportRunning(true);
    setCampaignImportMessage("Importing and verifying local campaigns…");
    try {
      const client = supabaseClient;
      const report = await importLocalCampaigns<LegacyCampaign>({
        storage: localStorage,
        sourceKey: campaignsStorageKey,
        markerKey: `creatorly-campaigns-migrated:${user.id}`,
        backupKey: `${campaignsStorageKey}:backup:v1`,
        reportKey: `${campaignsStorageKey}:import-report:v1`,
        isRecord: isLegacyCampaign,
        targetId: (id) => migratedCampaignId(id, user.id),
        getExisting: async (id) => {
          const { data, error } = await client.from("shared_campaign_records")
            .select("id, record").eq("id", id).maybeSingle();
          if (error) throw error;
          return data;
        },
        insertOne: async (row) => {
          const { error } = await client.from("shared_campaign_records")
            .insert({ id: row.id, record: row.record });
          if (error) throw error;
        },
        readBack: async (id) => {
          const { data, error } = await client.from("shared_campaign_records")
            .select("id, record").eq("id", id).maybeSingle();
          if (error) throw error;
          return data;
        },
      });
      const conflicts = report?.items.filter((item) => item.status.startsWith("Conflict")).length ?? 0;
      const failures = report?.items.filter((item) => item.status.startsWith("Failed")).length ?? 0;
      const pending = report?.items.filter((item) => item.status.startsWith("Pending")).length ?? 0;
      if (!report || (!conflicts && !failures && !pending)) {
        setCampaignMigrationPending(false);
        setCampaignImportMessage("Local campaigns were verified. The original local data and backup are retained.");
      } else {
        setCampaignImportMessage(`Import needs attention: ${conflicts} conflict(s), ${failures} failed, ${pending} pending. Exported backup and local data are retained.`);
      }
      const { data, error } = await client.from("shared_campaign_records")
        .select("id, record").order("updated_at", { ascending: false });
      if (error) throw error;
      setCampaigns((data ?? []).map(fromCampaignRecordRow));
    } catch (error) {
      setCampaignImportMessage(`Import stopped: ${errorMessage(error)}. Local data and backup are retained.`);
    } finally {
      setCampaignImportRunning(false);
    }
  }
  function exportCampaignImportBackup() {
    const backup = localStorage.getItem(`${campaignsStorageKey}:backup:v1`);
    const report = localStorage.getItem(`${campaignsStorageKey}:import-report:v1`);
    const source = localStorage.getItem(campaignsStorageKey);
    const contents = JSON.stringify({ exportedAt: new Date().toISOString(), source, backup, report }, null, 2);
    const blob = new Blob([contents], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `campaign-import-backup-${user.id}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }
  function openCampaignEditor(campaign: Campaign) {
    setSelectedCampaign(null);
    setEditingCampaignFor(campaign);
  }
  async function saveCampaignEdits(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingCampaignFor) return;
    const form = new FormData(event.currentTarget);
    const budgetInput = String(form.get("budget") || "").trim();
    const budget = budgetInput ? Number(budgetInput) : null;
    const spent = Number(form.get("spent"));
    if (
      (budget !== null && (!Number.isFinite(budget) || budget < 0)) ||
      !Number.isFinite(spent) ||
      spent < 0
    ) {
      toast("Enter valid non-negative budget and spent amounts.");
      return;
    }
    const updatedCampaign: Campaign = {
      ...editingCampaignFor,
      name: String(form.get("name")).trim(),
      brand: String(form.get("brand")).trim(),
      goal: String(form.get("goal")),
      budget,
      spent,
      start: String(form.get("start") || "").trim(),
      end: String(form.get("end") || "").trim(),
      status: String(form.get("status")),
    };
    setSavingCampaign(true);
    try {
      await persistCampaign(updatedCampaign);
      setEditingCampaignFor(null);
      toast("Campaign updated in the shared workspace");
    } catch (error) {
      toast(`Could not update campaign: ${errorMessage(error)}`);
    } finally {
      setSavingCampaign(false);
    }
  }
  function creatorsForCampaign(campaign: Campaign) {
    return people.filter((person) => creatorIsInCampaign(person, campaign.id));
  }
  function openCampaignAssignment(person: Influencer) {
    const available = campaigns.find(
      (campaign) => !creatorIsInCampaign(person, campaign.id),
    );
    setSelected(null);
    setCampaignChoice(available?.id || "");
    setCampaignAssignmentFor(person);
  }
  function toast(text: string) {
    setNotice(text);
    window.setTimeout(() => setNotice(""), 2600);
  }
  async function analyzeExternalProfile(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    const url = analysisQuery.trim();
    setAnalysisProfile(null);
    if (!/^https:\/\//i.test(url)) {
      toast("Masukkan link profil TikTok atau Instagram yang lengkap.");
      return;
    }
    setRefreshUrl(url);
    setAnalyzeOnly(true);
    setPage("Import");
  }
  function exportCsv() {
    const rows = [
      [
        "Name",
        "Username",
        "Platform",
        "Profile URL",
        "Niche",
        "Country",
        "Followers",
        "Total views (last 7 videos)",
        "Average views per video (last 7)",
        "Engagement rate",
        "Rate card (IDR)",
        "CPM (IDR)",
        "Mean CPM indicator",
        "Contract recommendation",
        "Email",
        "Data source",
        "Last updated",
      ],
      ...people.map((p) => {
        const viewMetrics = creatorViewMetrics(p);
        const cpm = creatorCpm(p);
        const indicator = cpmIndicator(cpm);
        return [
          p.name,
          p.handle,
          p.platform,
          p.externalProfile?.profileUrl || "",
          p.niche,
          p.country,
          p.externalProfile?.followerCount ??
            (p.externalProfile ? "" : p.followers),
          viewMetrics.totalViews ?? "",
          viewMetrics.averageViews === null
            ? ""
            : Math.round(viewMetrics.averageViews),
          engagementMetric(p) ?? "",
          p.price || "",
          cpm === null ? "" : Math.round(cpm),
          indicator || "",
          indicator ? contractDecision(indicator) : "",
          p.email,
          p.externalProfile?.dataSource || "manual/sample",
          p.externalProfile?.lastRefreshedAt || "",
        ];
      }),
    ];
    const csv = rows.map((r) => r.join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = "influencers.csv";
    a.click();
    URL.revokeObjectURL(a.href);
    toast("Influencer CSV exported");
  }
  async function addPerson(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("name"));
    const p: Influencer = {
      id: Date.now(),
      name,
      handle: String(f.get("handle")),
      platform: String(f.get("platform")),
      niche: String(f.get("niche")),
      country: String(f.get("country")),
      followers: Number(f.get("followers")),
      views: 0,
      engagement: Number(f.get("engagement")),
      price: Number(f.get("price")),
      email: String(f.get("email")),
      color: "#ded9cd",
      initials: name
        .split(" ")
        .map((s) => s[0])
        .slice(0, 2)
        .join("")
        .toUpperCase(),
      status: "Review",
    };
    try {
      await persistCreator(p);
      setModal("");
      toast("Influencer added to the shared database");
    } catch (error) {
      toast(`Could not save influencer: ${errorMessage(error)}`);
    }
  }
  async function saveImportedProfile(profile: ImportedProfile) {
    const normalize = (value: string) =>
      value.trim().replace(/\/$/, "").toLowerCase();
    const duplicate = people.find(
      (p) =>
        p.id === refreshTarget ||
        (p.platform === profile.platform &&
          (normalizedHandle(p.handle) === normalizedHandle(profile.username) ||
            (p.externalProfile?.providerCreatorId &&
              profile.providerCreatorId &&
              p.externalProfile.providerCreatorId ===
                profile.providerCreatorId) ||
            (p.externalProfile?.profileUrl &&
              normalize(p.externalProfile.profileUrl) ===
                normalize(profile.profileUrl)))),
    );
    const old = duplicate;
    const availableViews = profile.recentContent
      .map((item) => item.views)
      .filter((n): n is number => n !== null);
    const averageViews = availableViews.length
      ? Math.round(
          availableViews.reduce((sum, n) => sum + n, 0) / availableViews.length,
        )
      : (old?.views ?? 0);
    const displayName = profile.displayName || profile.username;
    const merged: Influencer = {
      id: old?.id || Date.now(),
      name: displayName,
      handle: `@${profile.username}`,
      platform: profile.platform,
      niche: old?.niche || "",
      country: old?.country || "",
      followers: profile.followerCount ?? old?.followers ?? 0,
      views: averageViews,
      engagement: profile.engagementRate ?? old?.engagement ?? 0,
      price: old?.price ?? 0,
      email: old?.email ?? "",
      color: old?.color || "#d7e8e5",
      initials: displayName
        .split(" ")
        .map((s) => s[0])
        .slice(0, 2)
        .join("")
        .toUpperCase(),
      status: old?.status || "Imported",
      externalProfile: profile,
      notes: old?.notes,
      campaignIds: old?.campaignIds,
    };
    try {
      await persistCreator(merged, old?.id);
    } catch (error) {
      toast(`Could not save profile: ${errorMessage(error)}`);
      return;
    }
    setModal("");
    setRefreshTarget(null);
    setRefreshUrl("");
    setAnalyzeOnly(false);
    setPage("Influencers");
    toast(
      old
        ? "Authorized profile data refreshed"
        : "Profile saved to the shared database",
    );
  }
  function openRateCardEditor(person: Influencer) {
    setEditingRateCardFor(person);
    setRateCardInput(person.price > 0 ? String(person.price) : "");
    setSelected(null);
  }
  async function saveRateCard(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingRateCardFor) return;
    const price = rateCardInput.trim() ? Number(rateCardInput) : 0;
    if (!Number.isFinite(price) || price < 0) {
      toast("Enter a valid rate card amount in Rupiah.");
      return;
    }
    setSavingCreator(true);
    try {
      const saved = await persistCreator(
        { ...editingRateCardFor, price },
        editingRateCardFor.id,
      );
      setEditingRateCardFor(null);
      setSelected(saved);
      toast("Rate card saved to the shared database");
    } catch (error) {
      toast(`Could not save rate card: ${errorMessage(error)}`);
    } finally {
      setSavingCreator(false);
    }
  }
  async function addCampaign(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("name"));
    const campaign: Campaign = {
      id: crypto.randomUUID(),
      name,
      brand: String(f.get("brand")),
      goal: String(f.get("goal")),
      budget: Number(f.get("budget")),
      spent: 0,
      start: "Jul 10",
      end: "Aug 10",
      status: "Planned",
      color: "#dfe5d8",
    };
    setSavingCampaign(true);
    try {
      await persistCampaign(campaign);
      setModal("");
      toast("Campaign created in the shared workspace");
    } catch (error) {
      toast(`Could not save campaign: ${errorMessage(error)}`);
    } finally {
      setSavingCampaign(false);
    }
  }
  async function assignCreatorToCampaign(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    if (!campaignAssignmentFor) return;
    const targetCampaignId =
      campaignChoice ||
      campaigns.find(
        (campaign) => !creatorIsInCampaign(campaignAssignmentFor, campaign.id),
      )?.id;
    if (!targetCampaignId) {
      toast("Choose a campaign before assigning this influencer.");
      return;
    }
    if (creatorIsInCampaign(campaignAssignmentFor, targetCampaignId)) {
      toast("This influencer is already in that campaign.");
      return;
    }
    setSavingAssignment(true);
    try {
      const saved = await persistCreator(
        {
          ...campaignAssignmentFor,
          campaignIds: [
            ...(campaignAssignmentFor.campaignIds || []).map(String),
            targetCampaignId,
          ],
        },
        campaignAssignmentFor.id,
      );
      setCampaignAssignmentFor(null);
      setSelected(saved);
      toast("Influencer added to the shared campaign");
    } catch (error) {
      toast(`Could not add influencer to campaign: ${errorMessage(error)}`);
    } finally {
      setSavingAssignment(false);
    }
  }
  const calcInputs = (
    <div className="calc-fields">
      {[
        ["followers", "Followers"],
        ["likes", "Likes"],
        ["comments", "Comments"],
        ["shares", "Shares (optional)"],
        ["views", "Views (optional)"],
      ].map(([key, label]) => (
        <label key={key}>
          {label}
          <input
            type="number"
            min="0"
            value={calc[key as keyof typeof calc] as string}
            onChange={(e) => setCalc({ ...calc, [key]: e.target.value })}
          />
        </label>
      ))}
    </div>
  );
  const rate =
    Number(calc.followers) > 0
      ? ((Number(calc.likes) +
          Number(calc.comments) +
          (calc.includeShares ? Number(calc.shares) : 0)) /
          Number(calc.followers)) *
        100
      : 0;
  const shell = (
    <>
      <aside className={`sidebar ${mobileOpen ? "open" : ""}`}>
        <div className="brand">
          <span className="brand-mark">N</span>
          <span>Noor Creative</span>
          <button
            className="mobile-close icon-button"
            onClick={() => setMobileOpen(false)}
          >
            <X size={17} />
          </button>
        </div>
        <div className="nav-title">MENU</div>
        <nav>
          {nav.map(({ label, page: destination, icon: Icon }) => (
            <button
              key={label}
              className={`nav-item ${page === destination ? "active" : ""}`}
              onClick={() => {
                setPage(destination);
                setMobileOpen(false);
              }}
            >
              <Icon size={17} />
              <span>{label}</span>
            </button>
          ))}
          {userRole !== "creator" && (
            <button
              className={`nav-item ${page === "Users" ? "active" : ""}`}
              onClick={() => {
                setPage("Users");
                setMobileOpen(false);
              }}
            >
              <Users size={17} />
              <span>Users &amp; roles</span>
            </button>
          )}
        </nav>
        <div className="nav-title tools-label">PREFERENCES</div>
        <button
          className={`nav-item ${page === "Settings" ? "active" : ""}`}
          onClick={() => setPage("Settings")}
        >
          <Settings size={17} />
          <span>Settings</span>
        </button>
      </aside>
      {mobileOpen && (
        <div className="backdrop" onClick={() => setMobileOpen(false)} />
      )}
    </>
  );
  return (
    <div className="app-shell">
      {shell}
      <main className="main">
        <header className="topbar">
          <button
            className="icon-button menu-button"
            onClick={() => setMobileOpen(true)}
          >
            <Menu size={20} />
          </button>
          <h1 className="topbar-title">
            {nav.find(({ page: destination }) => destination === page)?.label ??
              (page === "Settings" ? "Settings" : page === "Users" ? "Users & roles" : "Add influencer")}
          </h1>
          <div className="top-actions">
            <div
              className="account-menu-wrap"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node))
                  setAccountMenuOpen(false);
              }}
            >
              <button
                className="noor-user"
                aria-haspopup="menu"
                aria-expanded={accountMenuOpen}
                onClick={() => setAccountMenuOpen((open) => !open)}
                title="Menu akun"
              >
                <div className="top-avatar">
                  {user.email?.slice(0, 1).toUpperCase() || "A"}
                </div>
                <span>
                  <b>{user.email?.split("@")[0] || "Account"}</b>
                  <small>{user.email}</small>
                </span>
                <ChevronDown size={13} />
              </button>
              {accountMenuOpen && (
                <div className="account-menu" role="menu">
                  <button
                    role="menuitem"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      setAccountProfileOpen(true);
                    }}
                  >
                    <UserRound size={16} /> My Profile
                  </button>
                  <button role="menuitem" onClick={() => void signOut()}>
                    <LogOut size={16} /> Sign Out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>
        <div className="page-wrap">
          {page === "Users" && <UserRoleManager userRole={userRole} />}
          {page === "Overview" && (
            <>
              <div className="welcome-row">
                <div>
                  <div className="eyebrow">
                    <span className="eyebrow-mark">✳</span> YOUR CREATOR
                    WORKSPACE
                  </div>
                  <h1>
                    Good morning, Jamie <span className="wave">✳</span>
                  </h1>
                  <p>
                    Here’s what’s happening across your creator partnerships.
                  </p>
                </div>
                <button
                  className="button button-dark"
                  disabled={campaignsLoading}
                  onClick={() => setModal("campaign")}
                >
                  <Plus size={16} /> New campaign
                </button>
              </div>
              <div className="metric-grid">
                {[
                  {
                    label: "Total influencers",
                    value: people.length.toString(),
                    change: "+12.8%",
                    icon: Users,
                    tint: "peach",
                    desc: "vs. last month",
                  },
                  {
                    label: "Campaigns",
                    value: campaigns.length.toString(),
                    change: "+2 this month",
                    icon: Target,
                    tint: "sage",
                    desc: "across all brands",
                  },
                  {
                    label: "Avg. engagement",
                    value: avgEng.toFixed(1) + "%",
                    change: "+0.6%",
                    icon: Heart,
                    tint: "lavender",
                    desc: "vs. last month",
                  },
                  {
                    label: "Total reach",
                    value: compactCount(followers),
                    change: "+18.4%",
                    icon: Video,
                    tint: "butter",
                    desc: "combined followers",
                  },
                ].map((m) => (
                  <div className="metric-card" key={m.label}>
                    <div className="metric-top">
                      <span>{m.label}</span>
                      <span className={`metric-icon ${m.tint}`}>
                        <m.icon size={16} />
                      </span>
                    </div>
                    <div className="metric-value">{m.value}</div>
                    <div className="metric-foot">
                      <span className="positive">
                        <ArrowUpRight size={14} />
                        {m.change}
                      </span>
                      <span>{m.desc}</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="dashboard-grid">
                <section className="panel performance-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Campaign performance</h2>
                      <p>Reach and engagement across your campaigns</p>
                    </div>
                    <button
                      className="select-button"
                      onClick={() => setPage("Campaigns")}
                    >
                      View campaigns <ArrowRight size={14} />
                    </button>
                  </div>
                  <div className="chart-legend">
                    <strong>
                      8.42M <span>total reach</span>
                    </strong>
                    <strong className="engage-legend">
                      5.8% <span>avg. engagement</span>
                    </strong>
                  </div>
                  <div className="chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={trends}
                        margin={{ top: 10, right: 10, left: -18, bottom: 0 }}
                      >
                        <defs>
                          <linearGradient
                            id="reachFill"
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop
                              offset="0%"
                              stopColor="#f1768d"
                              stopOpacity={0.2}
                            />
                            <stop
                              offset="95%"
                              stopColor="#f1768d"
                              stopOpacity={0}
                            />
                          </linearGradient>
                        </defs>
                        <CartesianGrid vertical={false} stroke="#e1e7e2" />
                        <XAxis
                          dataKey="month"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: "#707b74", fontSize: 13 }}
                          dy={8}
                        />
                        <YAxis
                          axisLine={false}
                          tickLine={false}
                          tick={{ fill: "#707b74", fontSize: 13 }}
                        />
                        <Tooltip
                          contentStyle={{
                            border: "1px solid #e1e7e2",
                            borderRadius: 12,
                            fontSize: 14,
                          }}
                        />
                        <Area
                          type="monotone"
                          dataKey="reach"
                          stroke="#f1768d"
                          strokeWidth={2.5}
                          fill="url(#reachFill)"
                        />
                        <Area
                          type="monotone"
                          dataKey="engagement"
                          stroke="#ffa1b1"
                          strokeWidth={2}
                          fill="transparent"
                          strokeDasharray="4 4"
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </section>
                <section className="panel channel-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Platform mix</h2>
                      <p>Creator audience by platform</p>
                    </div>
                    <button
                      className="icon-button"
                      onClick={() => setPage("Influencers")}
                    >
                      <ArrowUpRight size={17} />
                    </button>
                  </div>
                  <div className="platform-list">
                    {["Instagram", "TikTok", "YouTube"].map((name, i) => {
                      const subset = people.filter((p) => p.platform === name),
                        total = subset.reduce(
                          (a, p) => a + (followerMetric(p) || 0),
                          0,
                        );
                      return (
                        <div className="platform-row" key={name}>
                          <span className={`platform-symbol platform-${i}`}>
                            {i === 0 ? (
                              <Instagram size={17} />
                            ) : i === 1 ? (
                              <Video size={17} />
                            ) : (
                              <Command size={17} />
                            )}
                          </span>
                          <span className="platform-name">
                            {name}
                            <small>{subset.length} creators</small>
                          </span>
                          <div className="platform-bar">
                            <i
                              style={{
                                width: `${Math.max(10, (total / (followers || 1)) * 100)}%`,
                                background: ["#f1768d", "#714052", "#50303d"][
                                  i
                                ],
                              }}
                            />
                          </div>
                          <b>{compactCount(total)}</b>
                        </div>
                      );
                    })}
                  </div>
                  <div className="mini-note">
                    <span className="note-spark">✳</span>
                    <span>
                      <b>Instagram is your top channel</b>
                      <small>Driving 46% of your total creator reach.</small>
                    </span>
                    <ArrowRight size={15} />
                  </div>
                </section>
              </div>
              <div className="bottom-grid">
                <section className="panel campaigns-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Active campaigns</h2>
                      <p>Keep an eye on what’s in motion</p>
                    </div>
                    <button
                      className="text-link"
                      onClick={() => setPage("Campaigns")}
                    >
                      View all <ArrowRight size={14} />
                    </button>
                  </div>
                  <div className="campaign-list">
                    {campaigns.slice(0, 3).map((c) => {
                      const utilization = campaignBudgetUtilization(c);
                      return (
                        <div className="campaign-row" key={c.id}>
                          <div
                            className="brand-stamp"
                            style={{ background: c.color }}
                          >
                            {c.brand.slice(0, 1)}
                          </div>
                          <div className="campaign-info">
                            <b>{c.name}</b>
                            <small>
                              {c.brand} <span>·</span>{" "}
                              {creatorsForCampaign(c).length} creators
                            </small>
                          </div>
                          <div className="campaign-progress">
                            <div>
                              <span>
                                {utilization === null
                                  ? "Budget TBD"
                                  : `${utilization}% spent`}
                              </span>
                              <small>
                                {c.budget === null
                                  ? "Budget TBD"
                                  : `${money(c.budget - c.spent)} left`}
                              </small>
                            </div>
                            <div className="progress">
                              <i
                                style={{
                                  width: `${utilization ?? 0}%`,
                                }}
                              />
                            </div>
                          </div>
                          <span
                            className={`status status-${c.status.toLowerCase()}`}
                          >
                            {c.status}
                          </span>
                          <button
                            className="row-more icon-button"
                            aria-label={`Edit ${c.name}`}
                            onClick={() => openCampaignEditor(c)}
                          >
                            <Ellipsis size={17} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
                <section className="panel top-creators">
                  <div className="panel-heading">
                    <div>
                      <h2>Creator spotlight</h2>
                      <p>Your top performers this month</p>
                    </div>
                    <button
                      className="text-link"
                      onClick={() => setPage("Influencers")}
                    >
                      See all <ArrowRight size={14} />
                    </button>
                  </div>
                  {[...people]
                    .sort(
                      (a, b) =>
                        (engagementMetric(b) ?? -1) -
                        (engagementMetric(a) ?? -1),
                    )
                    .slice(0, 3)
                    .map((p, i) => (
                      <button
                        className="spotlight-row"
                        key={p.id}
                        onClick={() => setSelected(p)}
                      >
                        <span className="rank">0{i + 1}</span>
                        <Avatar p={p} size={38} />
                        <span className="spotlight-name">
                          <b>{p.name}</b>
                          <small>{p.handle}</small>
                        </span>
                        <span className="spotlight-score">
                          <b>
                            {engagementMetric(p) === null
                              ? "—"
                              : `${engagementMetric(p)}%`}
                          </b>
                          <small>engagement</small>
                        </span>
                        <ArrowUpRight size={15} className="muted" />
                      </button>
                    ))}
                </section>
              </div>
              <div className="sample-note">
                <span>
                  <Sparkles size={13} /> Sample workspace
                </span>{" "}
                Metrics and profiles use sample data for demonstration. Connect
                your own records to see your numbers.
              </div>
            </>
          )}
          {page === "Influencers" && (
            <>
              <div className="welcome-row compact-welcome">
                <div>
                  <div className="eyebrow">
                    <span className="eyebrow-mark">✳</span> CREATOR NETWORK
                  </div>
                  <h1>Your influencers</h1>
                  <p>One home for every creator relationship.</p>
                </div>
                <button
                  className="button button-dark"
                  onClick={() => setModal("influencer")}
                >
                  <Plus size={16} /> Add influencer
                </button>
              </div>
              <section className="panel directory-panel">
                <div className="directory-toolbar">
                  <div className="search-box">
                    <Search size={17} />
                    <input
                      placeholder="Search creators, niches, handles..."
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    <kbd>⌘ K</kbd>
                  </div>
                  <select
                    value={platform}
                    onChange={(e) => setPlatform(e.target.value)}
                  >
                    <option>All platforms</option>
                    <option>Instagram</option>
                    <option>TikTok</option>
                    <option>YouTube</option>
                  </select>
                  <button
                    className="button button-outline"
                    onClick={() => toast("Showing all saved creators")}
                  >
                    <Filter size={15} /> Filters
                  </button>
                  <div className="toolbar-spacer" />
                  <button className="button button-outline" onClick={exportCsv}>
                    <Download size={15} /> Export
                  </button>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>
                          <input type="checkbox" aria-label="Select all" />
                        </th>
                        <th>
                          CREATOR <ArrowDownUp size={12} />
                        </th>
                        <th>PLATFORM</th>
                        <th>NICHE</th>
                        <th>
                          FOLLOWERS <ArrowDown size={12} />
                        </th>
                        <th>TOTAL VIEWS (7)</th>
                        <th>AVG. VIEWS / VIDEO</th>
                        <th>ENGAGEMENT</th>
                        <th>RATE CARD (IDR)</th>
                        <th>CPM</th>
                        <th>MEAN CPM INDICATOR</th>
                        <th>CONTRACT</th>
                        <th>STATUS</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((p) => {
                        const viewMetrics = creatorViewMetrics(p);
                        const cpm = creatorCpm(p);
                        const indicator = cpmIndicator(cpm);
                        return (
                          <tr key={p.id}>
                            <td>
                              <input
                                type="checkbox"
                                aria-label={`Select ${p.name}`}
                              />
                            </td>
                            <td>
                              <button
                                className="creator-cell"
                                onClick={() => setSelected(p)}
                              >
                                <Avatar p={p} size={36} />
                                <span>
                                  <b>{p.name}</b>
                                  <small>{p.handle}</small>
                                </span>
                              </button>
                            </td>
                            <td>
                              <span className="platform-cell">
                                {p.platform === "Instagram" ? (
                                  <Instagram size={14} />
                                ) : (
                                  <Video size={14} />
                                )}{" "}
                                {p.platform}
                              </span>
                            </td>
                            <td>{p.niche}</td>
                            <td>
                              {displayMetric(followerMetric(p), compactCount)}
                            </td>
                            <td>
                              {displayMetric(viewMetrics.totalViews, (value) =>
                                value.toLocaleString("id-ID"),
                              )}
                            </td>
                            <td>
                              {displayMetric(viewsMetric(p), (value) =>
                                value.toLocaleString("id-ID"),
                              )}
                            </td>
                            <td>
                              <span className="engagement-pill">
                                {engagementMetric(p) === null
                                  ? "—"
                                  : `${engagementMetric(p)}%`}
                              </span>
                            </td>
                            <td>
                              {p.price > 0 ? rateCardMoney(p.price) : "—"}
                            </td>
                            <td>
                              {displayMetric(cpm, (value) =>
                                rateCardMoney(Math.round(value)),
                              )}
                            </td>
                            <td>
                              <span
                                className={`cpm-indicator cpm-${cpmIndicatorTone(indicator)}`}
                              >
                                {indicator || "—"}
                              </span>
                            </td>
                            <td>
                              <span
                                className={`contract-decision contract-${contractDecisionTone(indicator)}`}
                              >
                                {contractDecision(indicator)}
                              </span>
                            </td>
                            <td>
                              {p.externalProfile ? (
                                <span
                                  className="source-badge"
                                  title={`Source: ${p.externalProfile.dataSource}`}
                                >
                                  {p.externalProfile.dataSource
                                    .replace("-api", " API")
                                    .replace("-", " ")}
                                </span>
                              ) : (
                                <span
                                  className={`status status-${p.status.toLowerCase()}`}
                                >
                                  {p.status}
                                </span>
                              )}
                            </td>
                            <td>
                              <button
                                className="icon-button"
                                aria-label={`View and edit ${p.name}`}
                                onClick={() => setSelected(p)}
                              >
                                <Ellipsis size={17} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {filtered.length === 0 && (
                    <div className="empty-state">
                      {peopleLoading
                        ? "Loading shared influencer records..."
                        : peopleError
                          ? `Could not load shared influencer records: ${peopleError}. Apply the shared creator database migration in Supabase, then refresh.`
                          : people.length === 0
                            ? "No influencers saved yet. Add an influencer or analyze a profile and save it here."
                            : "No creators match your search. Try another name or platform."}
                    </div>
                  )}
                </div>
                <div className="table-footer">
                  <span>
                    Showing <b>{filtered.length}</b> of <b>{people.length}</b>{" "}
                    creators
                  </span>
                  <div>
                    <button className="icon-button disabled">
                      <ChevronLeft size={16} />
                    </button>
                    <button className="page-number">1</button>
                    <button className="icon-button disabled">
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>
              </section>
            </>
          )}
          {page === "Campaigns" && (
            <>
              <div className="welcome-row compact-welcome">
                <div>
                  <div className="eyebrow">
                    <span className="eyebrow-mark">✳</span> YOUR PARTNERSHIPS
                  </div>
                  <h1>Campaigns, in motion</h1>
                  <p>
                    Plan thoughtful collaborations and keep every detail in
                    view.
                  </p>
                </div>
                <button
                  className="button button-dark"
                  onClick={() => setModal("campaign")}
                >
                  <Plus size={16} /> New campaign
                </button>
              </div>
              <div className="campaign-summary">
                {[
                  ["All campaigns", campaigns.length],
                  [
                    "In progress",
                    campaigns.filter((c) => c.status === "Active").length,
                  ],
                  [
                    "Total budget",
                    campaigns.some((campaign) => campaign.budget !== null)
                      ? money(budget)
                      : "TBD",
                  ],
                  [
                    "Budget utilized",
                    campaigns.some((campaign) => campaign.budget !== null)
                      ? money(campaigns.reduce((s, c) => s + c.spent, 0))
                      : "TBD",
                  ],
                ].map(([k, v]) => (
                  <div key={String(k)}>
                    <span>{k}</span>
                    <b>{v}</b>
                  </div>
                ))}
              </div>
              {(campaignImportMessage || campaignBackupAvailable) && (
                <div className="empty-state" role="alert">
                  {campaignImportMessage && <p>{campaignImportMessage}</p>}
                  <button className="button button-outline" onClick={exportCampaignImportBackup}>
                    <Download size={16} /> Export local backup and report
                  </button>
                  {campaignMigrationPending && (
                    <button
                      className="button button-dark"
                      disabled={campaignImportRunning}
                      onClick={() => {
                        exportCampaignImportBackup();
                        void runCampaignImport();
                      }}
                    >
                      <RefreshCw size={16} /> {campaignImportRunning ? "Importing…" : "Export backup and import"}
                    </button>
                  )}
                </div>
              )}
              <section className="campaign-cards">
                {campaignsLoading ? (
                  <div className="empty-state">Loading shared campaigns...</div>
                ) : campaignsError ? (
                  <div className="empty-state" role="alert">
                    Could not load shared campaigns: {campaignsError}
                  </div>
                ) : campaigns.length === 0 ? (
                  <div className="empty-state">
                    No shared campaigns yet. Create one to get started.
                  </div>
                ) : (
                  campaigns.map((c) => (
                    <article className="panel campaign-card" key={c.id}>
                      <div className="campaign-card-top">
                        <div
                          className="brand-stamp large"
                          style={{ background: c.color }}
                        >
                          {c.brand.slice(0, 1)}
                        </div>
                        <span
                          className={`status status-${c.status.toLowerCase()}`}
                        >
                          {c.status}
                        </span>
                        <button
                          className="icon-button"
                          aria-label={`Edit ${c.name}`}
                          onClick={() => openCampaignEditor(c)}
                        >
                          <Ellipsis size={17} />
                        </button>
                      </div>
                      <div className="eyebrow">{c.brand.toUpperCase()}</div>
                      <h2>{c.name}</h2>
                      <p>
                        {c.goal} <span>·</span> {creatorsForCampaign(c).length}{" "}
                        creators
                      </p>
                      <div className="campaign-card-meta">
                        <span>
                          <CalendarDays size={14} />
                          {campaignSchedule(c)}
                        </span>
                        <b>{c.budget === null ? "TBD" : money(c.budget)}</b>
                      </div>
                      <div className="progress">
                        <i
                          style={{
                            width: `${campaignBudgetUtilization(c) ?? 0}%`,
                          }}
                        />
                      </div>
                      <div className="campaign-card-meta muted">
                        <span>{money(c.spent)} spent</span>
                        <span>
                          {campaignBudgetUtilization(c) === null
                            ? "Budget TBD"
                            : `${campaignBudgetUtilization(c)}% utilized`}
                        </span>
                      </div>
                      <button
                        className="campaign-detail"
                        onClick={() => setSelectedCampaign(c)}
                      >
                        View campaign <ArrowRight size={14} />
                      </button>
                    </article>
                  ))
                )}
              </section>
            </>
          )}
          {page === "Calculator" && (
            <>
              <section className="noor-calculator-hero">
                <h1>Engagement Calculator</h1>
                <div className="social-marks">
                  <span className="ig-mark">
                    <Instagram size={15} />
                  </span>
                  <span className="tt-mark">♪</span>
                  <span className="yt-mark">▶</span>
                  <span className="fb-mark">f</span>
                </div>
                <p>
                  Masukkan link profil TikTok atau Instagram untuk menghitung
                  engagement dari data yang tersedia.
                </p>
                <form className="noor-search" onSubmit={analyzeExternalProfile}>
                  <Search size={15} />
                  <input
                    value={analysisQuery}
                    onChange={(e) => {
                      setAnalysisQuery(e.target.value);
                    }}
                    placeholder="https://www.instagram.com/username/"
                  />
                  <button type="submit">ANALYZE</button>
                </form>
              </section>
              {analysisProfile && (
                <section className="panel noor-result">
                  <div className="noor-profile">
                    <div className="noor-profile-avatar">
                      {analysisProfile.profilePictureUrl ? (
                        <img src={analysisProfile.profilePictureUrl} alt="" />
                      ) : (
                        (
                          analysisProfile.displayName ||
                          analysisProfile.username
                        )
                          .slice(0, 1)
                          .toUpperCase()
                      )}
                    </div>
                    <div>
                      <b>
                        {analysisProfile.displayName ||
                          analysisProfile.username}
                      </b>
                      <span>
                        @{analysisProfile.username} · {analysisProfile.platform}{" "}
                        · {analysisProfile.dataSource}
                      </span>
                    </div>
                    <button
                      className="button button-outline"
                      onClick={() => saveImportedProfile(analysisProfile)}
                    >
                      Save to influencers <ArrowRight size={14} />
                    </button>
                  </div>
                  <div className="noor-result-stats">
                    <div>
                      <span>Avg. Engagement Rate</span>
                      <b>
                        {analysisProfile.engagementRate === null
                          ? "Unavailable"
                          : `${analysisProfile.engagementRate}%`}
                      </b>
                    </div>
                    <div>
                      <span>Avg. Engagements</span>
                      <b>
                        {analysisProfile.engagementRate === null ||
                        analysisProfile.followerCount === null
                          ? "Unavailable"
                          : Math.round(
                              (analysisProfile.followerCount *
                                analysisProfile.engagementRate) /
                                100,
                            ).toLocaleString()}
                      </b>
                    </div>
                    <div>
                      <span>Avg. Views</span>
                      <b>
                        {displayMetric(
                          viewsMetric({
                            externalProfile: analysisProfile,
                          } as Influencer),
                          (value) => value.toLocaleString(),
                        )}
                      </b>
                    </div>
                  </div>
                  {analysisProfile.providerWarning && (
                    <p className="profile-analysis-warning">
                      {analysisProfile.providerWarning}
                    </p>
                  )}
                  <p className="profile-analysis-note">
                    Berdasarkan {analysisProfile.recentContent.length} konten
                    terbaru.{" "}
                    {analysisProfile.engagementRate === null
                      ? engagementSampleCount(analysisProfile) === 0
                        ? "No recent posts have complete likes/comments data. "
                        : "The provider did not return a usable engagement rate. "
                      : `Engagement is based on ${engagementSampleCount(analysisProfile)} posts with likes and comments available. `}
                    Data yang tidak tersedia tidak diestimasi.
                  </p>
                </section>
              )}
              <details className="manual-calculator">
                <summary>
                  Calculate manually from post metrics <ChevronDown size={14} />
                </summary>
                <div className="calculator-layout">
                  <section className="panel calculator-panel">
                    <div className="panel-heading">
                      <div>
                        <h2>Enter creator metrics</h2>
                        <p>Use numbers from a recent post or campaign brief.</p>
                      </div>
                    </div>
                    {calcInputs}
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={calc.includeShares}
                        onChange={(e) =>
                          setCalc({ ...calc, includeShares: e.target.checked })
                        }
                      />{" "}
                      Include shares in engagement rate
                    </label>
                    <div className="formula-box">
                      <b>
                        Engagement rate = (likes + comments
                        {calc.includeShares ? " + shares" : ""}) ÷ followers ×
                        100
                      </b>
                      <span>
                        Uses followers as the denominator. For a video-specific
                        rate, use views.
                      </span>
                    </div>
                  </section>
                  <section className="panel result-panel">
                    <span className="metric-icon sage">
                      <Gauge size={17} />
                    </span>
                    <div className="eyebrow">ENGAGEMENT RATE</div>
                    <div className="result-value">
                      {rate.toFixed(2)}
                      <span>%</span>
                    </div>
                    <p>
                      {rate >= 5
                        ? "A strong engagement signal for this audience."
                        : rate >= 3
                          ? "A healthy rate. Compare with similar creators and formats."
                          : "Consider reviewing a few posts for more context."}
                    </p>
                    <div className="result-divider" />
                    <div className="result-detail">
                      <span>Followers</span>
                      <b>{Number(calc.followers).toLocaleString()}</b>
                    </div>
                    <div className="result-detail">
                      <span>Total interactions</span>
                      <b>
                        {(
                          Number(calc.likes) +
                          Number(calc.comments) +
                          (calc.includeShares ? Number(calc.shares) : 0)
                        ).toLocaleString()}
                      </b>
                    </div>
                    <button
                      className="button button-outline full-button"
                      onClick={() => toast("Calculation saved locally")}
                    >
                      Save this calculation <ArrowRight size={15} />
                    </button>
                  </section>
                </div>
                <section className="panel view-calc">
                  <div>
                    <h2>Engagement by views</h2>
                    <p>
                      Useful for video-first platforms like TikTok and YouTube.
                    </p>
                  </div>
                  <b>
                    {Number(calc.views) > 0
                      ? (
                          ((Number(calc.likes) + Number(calc.comments)) /
                            Number(calc.views)) *
                          100
                        ).toFixed(2) + "%"
                      : "Add views above to calculate"}
                  </b>
                  <span>(likes + comments) ÷ views × 100</span>
                </section>
              </details>
            </>
          )}
          {page === "Import" && (
            <ProfileImport
              onClose={() => {
                setPage(analyzeOnly ? "Calculator" : "Influencers");
                setRefreshTarget(null);
                setAnalyzeOnly(false);
              }}
              onSave={saveImportedProfile}
              onAnalyze={
                analyzeOnly
                  ? (profile) => {
                      setAnalysisProfile(profile);
                      setAnalysisQuery(profile.profileUrl);
                      setPage("Calculator");
                      setAnalyzeOnly(false);
                    }
                  : undefined
              }
              onManual={() => {
                setPage("Influencers");
                setAnalyzeOnly(false);
                setModal("influencer");
              }}
              initialUrl={refreshUrl}
              refresh={refreshTarget !== null}
            />
          )}
          {page === "Settings" && (
            <>
              <div className="welcome-row compact-welcome">
                <div>
                  <div className="eyebrow">
                    <span className="eyebrow-mark">✳</span> PREFERENCES
                  </div>
                  <h1>Workspace settings</h1>
                  <p>Make this space feel like yours.</p>
                </div>
              </div>
              <section className="panel settings-panel">
                <h2>Workspace profile</h2>
                <p>Basic details for your creator partnerships workspace.</p>
                <label>
                  Workspace name
                  <input value="Noor Creative" readOnly />
                </label>
                <label>
                  Default currency
                  <select defaultValue="IDR">
                    <option value="IDR">IDR — Indonesian Rupiah</option>
                  </select>
                </label>
                <label>
                  Data storage
                  <span className="settings-readout">
                    Shared Supabase database{" "}
                    <span
                      className={`status ${peopleError || campaignsError ? "status-review" : "status-active"}`}
                    >
                      {peopleLoading || campaignsLoading
                        ? "Connecting"
                        : peopleError || campaignsError
                          ? "Setup required"
                          : "Connected"}
                    </span>
                  </span>
                </label>
                <div className="settings-foot">
                  <span>
                    Influencers, campaigns, and assignments are shared with
                    signed-in users.
                  </span>
                </div>
              </section>
              <div className="sample-note">
                <span>
                  <Sparkles size={13} /> Shared creator workspace
                </span>{" "}
                Influencers, campaigns, and their assignments sync through
                Supabase across signed-in devices.
              </div>
            </>
          )}
        </div>
        <footer className="footer-shell">
          <div className="footer">
            <span>© 2026 Noor Creative</span>
            <span>
              Made for better partnerships{" "}
              <span className="footer-spark">✳</span>
            </span>
          </div>
        </footer>
      </main>
      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => e.target === e.currentTarget && setModal("")}
        >
          <div className="modal">
            <div className="modal-head">
              <div>
                <div className="eyebrow">ADD TO YOUR WORKSPACE</div>
                <h2>
                  {modal === "influencer"
                    ? "Add an influencer"
                    : "Start a campaign"}
                </h2>
              </div>
              <button className="icon-button" onClick={() => setModal("")}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={modal === "influencer" ? addPerson : addCampaign}>
              {modal === "influencer" ? (
                <>
                  <div className="form-grid">
                    <label>
                      Full name
                      <input
                        required
                        name="name"
                        placeholder="e.g. Alex Morgan"
                      />
                    </label>
                    <label>
                      Username
                      <input required name="handle" placeholder="@username" />
                    </label>
                    <label>
                      Platform
                      <select name="platform">
                        <option>Instagram</option>
                        <option>TikTok</option>
                        <option>YouTube</option>
                      </select>
                    </label>
                    <label>
                      Niche
                      <input required name="niche" placeholder="e.g. Beauty" />
                    </label>
                    <label>
                      Country
                      <input
                        required
                        name="country"
                        placeholder="e.g. Canada"
                      />
                    </label>
                    <label>
                      Followers
                      <input
                        required
                        name="followers"
                        type="number"
                        min="1"
                        placeholder="25000"
                      />
                    </label>
                    <label>
                      Engagement rate (%)
                      <input
                        required
                        name="engagement"
                        type="number"
                        step="0.1"
                        min="0"
                        placeholder="4.5"
                      />
                    </label>
                    <label>
                      Rate card (IDR)
                      <input
                        required
                        name="price"
                        type="number"
                        min="0"
                        placeholder="200000"
                      />
                    </label>
                    <label className="form-wide">
                      Email
                      <input
                        required
                        name="email"
                        type="email"
                        placeholder="creator@example.com"
                      />
                    </label>
                  </div>
                </>
              ) : (
                <div className="form-grid">
                  <label>
                    Campaign name
                    <input
                      required
                      name="name"
                      placeholder="e.g. Summer, Naturally"
                    />
                  </label>
                  <label>
                    Brand or client
                    <input required name="brand" placeholder="e.g. Aesop" />
                  </label>
                  <label>
                    Objective
                    <select name="goal">
                      <option>Brand awareness</option>
                      <option>Product launch</option>
                      <option>Engagement</option>
                      <option>Conversions</option>
                      <option>Content creation</option>
                    </select>
                  </label>
                  <label>
                    Campaign budget (USD)
                    <input
                      required
                      name="budget"
                      type="number"
                      min="1"
                      placeholder="15000"
                    />
                  </label>
                </div>
              )}
              <div className="modal-actions">
                <button
                  type="button"
                  className="button button-outline"
                  onClick={() => setModal("")}
                >
                  Cancel
                </button>
                <button
                  className="button button-dark"
                  disabled={
                    savingCampaign ||
                    (modal !== "influencer" && campaignsLoading)
                  }
                >
                  <Plus size={15} />
                  {savingCampaign
                    ? "Saving..."
                    : modal === "influencer"
                      ? "Add influencer"
                      : "Create campaign"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {accountProfileOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) =>
            event.target === event.currentTarget && setAccountProfileOpen(false)
          }
        >
          <section
            className="modal account-profile-modal"
            aria-labelledby="account-profile-title"
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">YOUR ACCOUNT</div>
                <h2 id="account-profile-title">My Profile</h2>
              </div>
              <button
                className="icon-button"
                aria-label="Close profile"
                onClick={() => setAccountProfileOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="account-profile-details">
              <div className="top-avatar">
                {user.email?.slice(0, 1).toUpperCase() || "A"}
              </div>
              <div>
                <b>{user.email?.split("@")[0] || "Account"}</b>
                <span>{user.email}</span>
              </div>
            </div>
            <p className="account-profile-note">
              Your account is managed securely with Supabase.
            </p>
          </section>
        </div>
      )}
      {editingRateCardFor && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingCreator)
              setEditingRateCardFor(null);
          }}
        >
          <section
            className="modal rate-card-modal"
            aria-labelledby="rate-card-title"
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">CREATOR PRICING</div>
                <h2 id="rate-card-title">Edit rate card</h2>
                <p className="rate-card-creator">
                  {editingRateCardFor.name} · {editingRateCardFor.handle}
                </p>
              </div>
              <button
                className="icon-button"
                aria-label="Close rate card editor"
                disabled={savingCreator}
                onClick={() => setEditingRateCardFor(null)}
              >
                <X size={18} />
              </button>
            </div>
            <form onSubmit={saveRateCard}>
              <label>
                Rate card (IDR)
                <input
                  autoFocus
                  type="number"
                  min="0"
                  step="1000"
                  inputMode="numeric"
                  value={rateCardInput}
                  onChange={(event) => setRateCardInput(event.target.value)}
                  placeholder="e.g. 200000"
                  disabled={savingCreator}
                />
              </label>
              <p className="rate-card-help">
                CPM, indicator, and contract recommendation update from the
                latest seven videos with available view counts.
              </p>
              <div className="modal-actions">
                <button
                  type="button"
                  className="button button-outline"
                  disabled={savingCreator}
                  onClick={() => setEditingRateCardFor(null)}
                >
                  Cancel
                </button>
                <button className="button button-dark" disabled={savingCreator}>
                  {savingCreator ? "Saving..." : "Save rate card"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {selected && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => e.target === e.currentTarget && setSelected(null)}
        >
          <div className="modal profile-modal">
            <button
              className="icon-button profile-close"
              onClick={() => setSelected(null)}
            >
              <X size={18} />
            </button>
            <div className="profile-hero">
              <Avatar p={selected} size={70} />
              <div>
                <span className="eyebrow">
                  {selected.platform.toUpperCase()} CREATOR
                </span>
                <h2>{selected.name}</h2>
                <p>
                  {selected.handle} <span>·</span> {selected.country}
                </p>
              </div>
            </div>
            <div className="profile-stats">
              <div>
                <span>Followers</span>
                <b>
                  {selected.externalProfile
                    ? displayMetric(
                        selected.externalProfile.followerCount,
                        compactCount,
                      )
                    : compactCount(selected.followers)}
                </b>
              </div>
              <div>
                <span>Avg. views</span>
                <b>
                  {selected.externalProfile
                    ? displayMetric(viewsMetric(selected), (n) =>
                        n.toLocaleString(),
                      )
                    : selected.views.toLocaleString()}
                </b>
              </div>
              <div>
                <span>Engagement</span>
                <b>
                  {selected.externalProfile
                    ? displayMetric(
                        selected.externalProfile.engagementRate,
                        (n) => `${n}%`,
                      )
                    : `${selected.engagement}%`}
                </b>
              </div>
            </div>
            <div className="profile-info">
              <span>Display name</span>
              <b>{selected.externalProfile?.displayName || selected.name}</b>
              <span>Bio</span>
              <b>{selected.externalProfile?.bio || "—"}</b>
              <span>Following</span>
              <b>
                {selected.externalProfile
                  ? displayMetric(
                      selected.externalProfile.followingCount,
                      (n) => n.toLocaleString(),
                    )
                  : "—"}
              </b>
              <span>Posts / videos</span>
              <b>
                {selected.externalProfile
                  ? displayMetric(selected.externalProfile.contentCount, (n) =>
                      n.toLocaleString(),
                    )
                  : "—"}
              </b>
              <span>Content niche</span>
              <b>{selected.niche || "—"}</b>
              <span>Rate card</span>
              <b>
                {selected.price > 0
                  ? `${rateCardMoney(selected.price)} per collaboration`
                  : "—"}
              </b>
              <span>Total views (last 7)</span>
              <b>
                {displayMetric(
                  creatorViewMetrics(selected).totalViews,
                  (value) => value.toLocaleString("id-ID"),
                )}
              </b>
              <span>CPM</span>
              <b>
                {displayMetric(creatorCpm(selected), (value) =>
                  rateCardMoney(Math.round(value)),
                )}
              </b>
              <span>Mean CPM indicator</span>
              <b>{cpmIndicator(creatorCpm(selected)) || "—"}</b>
              <span>Contract recommendation</span>
              <b>{contractDecision(cpmIndicator(creatorCpm(selected)))}</b>
              <span>Contact</span>
              <b>{selected.email || "—"}</b>
              <span>Campaign history</span>
              <b>
                {selected.id % 2 === 0 ? "2 collaborations" : "1 collaboration"}
              </b>
            </div>
            {selected.externalProfile && (
              <section className="external-profile-meta">
                <div>
                  <span>Data source</span>
                  <b>{selected.externalProfile.dataSource}</b>
                </div>
                <div>
                  <span>Last updated</span>
                  <b>
                    {new Date(
                      selected.externalProfile.lastRefreshedAt,
                    ).toLocaleString()}
                  </b>
                </div>
                <div>
                  <span>Refresh state</span>
                  <b className="refresh-state">
                    {Date.now() -
                      Date.parse(selected.externalProfile.lastRefreshedAt) >
                    7 * 86400000
                      ? "Stale · older than 7 days"
                      : selected.externalProfile.retrievalStatus}
                  </b>
                </div>
                <div className="external-actions">
                  <a
                    href={selected.externalProfile.profileUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open social profile
                  </a>
                  <button
                    className="button button-outline"
                    onClick={() => {
                      setRefreshTarget(selected.id);
                      setRefreshUrl(selected.externalProfile!.profileUrl);
                      setSelected(null);
                      setPage("Import");
                    }}
                  >
                    <RefreshCw size={14} /> Refresh Profile Data
                  </button>
                </div>
              </section>
            )}
            {selected.externalProfile?.recentContent.length ? (
              <section className="external-posts">
                <h3>Recent public content</h3>
                {selected.externalProfile.recentContent.map((item, index) => (
                  <article className="external-post" key={item.id || index}>
                    {item.url ? (
                      <a href={item.url} target="_blank" rel="noreferrer">
                        {item.mediaType || "Open content"}
                      </a>
                    ) : (
                      <span>{item.mediaType || "Content item"}</span>
                    )}
                    <small>
                      {item.publishedAt?.slice(0, 10) || "Date unavailable"}
                    </small>
                    {item.caption && <p>{item.caption}</p>}
                    <small>
                      Views {item.views ?? "—"} · Likes {item.likes ?? "—"} ·
                      Comments {item.comments ?? "—"} · Shares{" "}
                      {item.shares ?? "—"}
                    </small>
                  </article>
                ))}
              </section>
            ) : null}
            {selected.externalProfile?.providerWarning && (
              <p className="external-warning">
                {selected.externalProfile.providerWarning}
              </p>
            )}
            <div className="modal-actions">
              <button
                className="button button-outline"
                onClick={() => openRateCardEditor(selected)}
              >
                Edit rate card
              </button>
              <button
                className="button button-outline"
                onClick={() => {
                  navigator.clipboard?.writeText(selected.email);
                  toast("Email copied to clipboard");
                }}
              >
                Copy contact
              </button>
              <button
                className="button button-dark"
                onClick={() => openCampaignAssignment(selected)}
              >
                Add to campaign <ArrowRight size={15} />
              </button>
            </div>
          </div>
        </div>
      )}
      {campaignAssignmentFor && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingAssignment)
              setCampaignAssignmentFor(null);
          }}
        >
          <section
            className="modal campaign-assignment-modal"
            aria-labelledby="campaign-assignment-title"
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">CREATOR PARTNERSHIPS</div>
                <h2 id="campaign-assignment-title">Add to campaign</h2>
                <p className="rate-card-creator">
                  {campaignAssignmentFor.name} · {campaignAssignmentFor.handle}
                </p>
              </div>
              <button
                className="icon-button"
                aria-label="Close campaign assignment"
                disabled={savingAssignment}
                onClick={() => setCampaignAssignmentFor(null)}
              >
                <X size={18} />
              </button>
            </div>
            {campaignsLoading ? (
              <p>Loading shared campaigns...</p>
            ) : campaignsError ? (
              <p className="external-warning" role="alert">
                Could not load campaigns: {campaignsError}
              </p>
            ) : campaigns.length === 0 ? (
              <div className="campaign-assignment-empty">
                <p>Create a campaign before assigning an influencer.</p>
                <button
                  className="button button-outline"
                  onClick={() => {
                    setCampaignAssignmentFor(null);
                    setModal("campaign");
                  }}
                >
                  Create campaign
                </button>
              </div>
            ) : campaigns.every((campaign) =>
                creatorIsInCampaign(campaignAssignmentFor, campaign.id),
              ) ? (
              <p>This influencer is already assigned to every campaign.</p>
            ) : (
              <form onSubmit={assignCreatorToCampaign}>
                <label>
                  Choose a campaign
                  <select
                    required
                    value={
                      campaignChoice ||
                      campaigns.find(
                        (campaign) =>
                          !creatorIsInCampaign(
                            campaignAssignmentFor,
                            campaign.id,
                          ),
                      )?.id ||
                      ""
                    }
                    name="campaignId"
                    onChange={(event) => setCampaignChoice(event.target.value)}
                    disabled={savingAssignment}
                  >
                    {campaigns
                      .filter(
                        (campaign) =>
                          !creatorIsInCampaign(
                            campaignAssignmentFor,
                            campaign.id,
                          ),
                      )
                      .map((campaign) => (
                        <option key={campaign.id} value={campaign.id}>
                          {campaign.name} · {campaign.brand}
                        </option>
                      ))}
                  </select>
                </label>
                <div className="modal-actions">
                  <button
                    type="button"
                    className="button button-outline"
                    disabled={savingAssignment}
                    onClick={() => setCampaignAssignmentFor(null)}
                  >
                    Cancel
                  </button>
                  <button
                    className="button button-dark"
                    disabled={savingAssignment}
                  >
                    {savingAssignment ? "Saving..." : "Add influencer"}
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      )}
      {editingCampaignFor && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !savingCampaign)
              setEditingCampaignFor(null);
          }}
        >
          <section
            className="modal campaign-edit-modal"
            aria-labelledby="campaign-edit-title"
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">SHARED CAMPAIGN</div>
                <h2 id="campaign-edit-title">Edit campaign</h2>
              </div>
              <button
                className="icon-button"
                aria-label="Close campaign editor"
                disabled={savingCampaign}
                onClick={() => setEditingCampaignFor(null)}
              >
                <X size={18} />
              </button>
            </div>
            <form key={editingCampaignFor.id} onSubmit={saveCampaignEdits}>
              <div className="form-grid">
                <label>
                  Campaign name
                  <input
                    required
                    name="name"
                    defaultValue={editingCampaignFor.name}
                    disabled={savingCampaign}
                  />
                </label>
                <label>
                  Brand or client
                  <input
                    required
                    name="brand"
                    defaultValue={editingCampaignFor.brand}
                    disabled={savingCampaign}
                  />
                </label>
                <label>
                  Objective
                  <select
                    name="goal"
                    defaultValue={editingCampaignFor.goal}
                    disabled={savingCampaign}
                  >
                    <option>Brand awareness</option>
                    <option>Product launch</option>
                    <option>Engagement</option>
                    <option>Conversions</option>
                    <option>Content creation</option>
                  </select>
                </label>
                <label>
                  Campaign budget (USD)
                  <input
                    name="budget"
                    type="number"
                    min="0"
                    step="1"
                    placeholder="Leave blank if undecided"
                    defaultValue={editingCampaignFor.budget ?? ""}
                    disabled={savingCampaign}
                  />
                </label>
                <label>
                  Amount spent (USD)
                  <input
                    name="spent"
                    type="number"
                    min="0"
                    step="1"
                    defaultValue={editingCampaignFor.spent}
                    disabled={savingCampaign}
                  />
                </label>
                <label>
                  Status
                  <select
                    name="status"
                    defaultValue={editingCampaignFor.status}
                    disabled={savingCampaign}
                  >
                    <option>Draft</option>
                    <option>Planned</option>
                    <option>Active</option>
                    <option>Completed</option>
                  </select>
                </label>
                <label>
                  Start
                  <input
                    name="start"
                    defaultValue={editingCampaignFor.start}
                    placeholder="e.g. Dec 01"
                    disabled={savingCampaign}
                  />
                </label>
                <label>
                  End
                  <input
                    name="end"
                    defaultValue={editingCampaignFor.end}
                    placeholder="e.g. Dec 15"
                    disabled={savingCampaign}
                  />
                </label>
              </div>
              <div className="modal-actions">
                <button
                  type="button"
                  className="button button-outline"
                  disabled={savingCampaign}
                  onClick={() => setEditingCampaignFor(null)}
                >
                  Cancel
                </button>
                <button
                  className="button button-dark"
                  disabled={savingCampaign}
                >
                  {savingCampaign ? "Saving..." : "Save changes"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {selectedCampaign && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) =>
            event.target === event.currentTarget && setSelectedCampaign(null)
          }
        >
          <section
            className="modal campaign-details-modal"
            aria-labelledby="campaign-details-title"
          >
            <div className="modal-head">
              <div>
                <div className="eyebrow">{selectedCampaign.brand}</div>
                <h2 id="campaign-details-title">{selectedCampaign.name}</h2>
                <p className="rate-card-creator">{selectedCampaign.goal}</p>
              </div>
              <button
                className="icon-button"
                aria-label="Close campaign details"
                onClick={() => setSelectedCampaign(null)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="campaign-detail-summary">
              <div>
                <span>Budget</span>
                <b>
                  {selectedCampaign.budget === null
                    ? "Belum ditentukan"
                    : money(selectedCampaign.budget)}
                </b>
              </div>
              <div>
                <span>Spent</span>
                <b>{money(selectedCampaign.spent)}</b>
              </div>
              <div>
                <span>Status</span>
                <b>{selectedCampaign.status}</b>
              </div>
            </div>
            <h3 className="campaign-influencers-title">
              Influencers ({creatorsForCampaign(selectedCampaign).length})
            </h3>
            {creatorsForCampaign(selectedCampaign).length ? (
              <div className="campaign-influencer-list">
                {creatorsForCampaign(selectedCampaign).map((person) => (
                  <button
                    className="campaign-influencer-row"
                    key={person.id}
                    onClick={() => {
                      setSelectedCampaign(null);
                      setSelected(person);
                    }}
                  >
                    <Avatar p={person} size={36} />
                    <span>
                      <b>{person.name}</b>
                      <small>
                        {person.handle} · {person.platform}
                      </small>
                    </span>
                    <ArrowRight size={15} />
                  </button>
                ))}
              </div>
            ) : (
              <p className="campaign-assignment-empty">
                No influencers have been assigned yet. Open an influencer
                profile and choose <b>Add to campaign</b>.
              </p>
            )}
            <div className="modal-actions">
              <button
                className="button button-outline"
                onClick={() => openCampaignEditor(selectedCampaign)}
              >
                Edit campaign
              </button>
              <button
                className="button button-dark"
                onClick={() => setSelectedCampaign(null)}
              >
                Done
              </button>
            </div>
          </section>
        </div>
      )}
      {notice && (
        <div className="toast">
          <Check size={15} />
          {notice}
        </div>
      )}
    </div>
  );
}
export default App;
