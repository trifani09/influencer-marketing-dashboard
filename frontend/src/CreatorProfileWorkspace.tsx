import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "./api";
import { apiRequest, useAuth } from "./Auth";

type CreatorProfile = {
  full_name: string;
  email: string;
  whatsapp: string | null;
  location: string | null;
  bio: string | null;
  niche: string | null;
  preferred_platforms: string[];
  verified: boolean;
  creator_social_accounts?: SocialAccount[];
};
type SocialAccount = {
  id: string;
  platform: string;
  username: string;
  profile_url: string;
  follower_count: number | null;
  verified: boolean;
};

const platforms = ["Instagram", "TikTok", "YouTube", "Facebook", "Threads"];

export default function CreatorProfileWorkspace({ path, needsProfile, signOut }: {
  path: string;
  needsProfile: boolean;
  signOut: () => Promise<void>;
}) {
  const { user } = useAuth();
  const [profile, setProfile] = useState<CreatorProfile>();
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const editing = path === "/creator/profile";

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      setLoading(true);
      setError("");
      try {
        const result = await apiRequest<CreatorProfile>("/api/v1/creator/profile", { signal: controller.signal });
        if (!controller.signal.aborted) {
          setProfile(result.data);
          setAccounts(result.data.creator_social_accounts ?? []);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 404) {
          setProfile(undefined);
          setAccounts([]);
        } else setError(failure instanceof Error ? failure.message : "Profil gagal dimuat.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [user.id]);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const payload = {
      full_name: value("full_name"),
      email: value("email"),
      whatsapp: value("whatsapp") || null,
      location: value("location") || null,
      bio: value("bio") || null,
      niche: value("niche") || null,
      preferred_platforms: form.getAll("preferred_platforms").map(String),
    };
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await apiRequest<CreatorProfile>("/api/v1/creator/profile", { method: "PATCH", body: payload });
      setProfile({ ...result.data, creator_social_accounts: accounts });
      setNotice("Profil berhasil disimpan.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Profil gagal disimpan.");
    } finally { setBusy(false); }
  }

  async function addAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const payload = {
      platform: String(form.get("platform")),
      username: String(form.get("username") ?? "").trim().replace(/^@/, ""),
      profile_url: String(form.get("profile_url") ?? "").trim(),
      follower_count: Number(form.get("follower_count") || 0),
    };
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await apiRequest<SocialAccount>("/api/v1/creator/profile/social-accounts", { method: "POST", body: payload });
      setAccounts((current) => [...current, result.data]);
      setNotice("Akun media sosial berhasil ditambahkan.");
      formElement.reset();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Akun gagal ditambahkan.");
    } finally { setBusy(false); }
  }

  return (
    <main className="campaign-workspace creator-profile-workspace">
      <nav aria-label="Creator workspace">
        <a href="/creator" aria-current={path === "/creator" ? "page" : undefined}>Overview</a>{" · "}
        <a href="/creator/profile" aria-current={editing ? "page" : undefined}>My profile</a>
        {" · "}<a href="/creator/campaigns">Campaigns</a>
      </nav>
      <h1>{editing ? "My creator profile" : "Creator workspace"}</h1>
      <p>Lengkapi profil dan akun media sosial agar tim Noor Creative dapat mengenal akunmu dan kamu bisa mendaftar campaign.</p>
      {!editing && needsProfile && <p className="creator-profile-cta">Profilmu belum lengkap. <a href="/creator/profile">Lengkapi profil sekarang</a></p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {loading ? <p role="status">Memuat profil…</p> : <>
        {profile?.verified && <p className="creator-verified" role="status">Profil terverifikasi</p>}
        {editing && <form className="panel" onSubmit={saveProfile}>
          <fieldset disabled={busy}>
            <legend>Informasi profil</legend>
            <label>Nama lengkap <input name="full_name" required maxLength={200} defaultValue={profile?.full_name ?? ""} /></label>
            <label>Email <input name="email" type="email" required maxLength={320} defaultValue={profile?.email ?? user.email ?? ""} /></label>
            <label>WhatsApp <input name="whatsapp" type="tel" placeholder="+62…" defaultValue={profile?.whatsapp ?? ""} /></label>
            <label>Domisili <input name="location" placeholder="Kota, provinsi" defaultValue={profile?.location ?? ""} /></label>
            <label>Niche konten <input name="niche" placeholder="Contoh: cooking, beauty, parenting" defaultValue={profile?.niche ?? ""} /></label>
            <label>Bio singkat <textarea name="bio" rows={4} maxLength={2000} defaultValue={profile?.bio ?? ""} /></label>
            <fieldset className="creator-platform-options">
              <legend>Platform yang digunakan</legend>
              {platforms.map((platform) => <label key={platform}>
                <input type="checkbox" name="preferred_platforms" value={platform.toLowerCase()} defaultChecked={profile?.preferred_platforms?.includes(platform.toLowerCase())} />
                {platform}
              </label>)}
            </fieldset>
            <button type="submit">{busy ? "Menyimpan…" : "Simpan profil"}</button>
          </fieldset>
        </form>}
        <section className="panel">
          <h2>Akun media sosial</h2>
          {!profile && <p>Simpan informasi profil terlebih dahulu sebelum menambahkan akun sosial.</p>}
          {accounts.length > 0 && <ul className="creator-social-list">{accounts.map((account) => <li key={account.id}>
            <a href={account.profile_url} target="_blank" rel="noreferrer">{account.platform} · @{account.username}</a>
            {account.follower_count !== null && <span>{account.follower_count.toLocaleString("id-ID")} pengikut</span>}
            {account.verified && <span className="creator-verified">Terverifikasi</span>}
          </li>)}</ul>}
          {profile && <form onSubmit={addAccount}>
            <fieldset disabled={busy}>
              <legend>Tambah akun</legend>
              <label>Platform <select name="platform" defaultValue="instagram">
                <option value="instagram">Instagram</option><option value="tiktok">TikTok</option><option value="youtube">YouTube</option><option value="facebook">Facebook</option><option value="threads">Threads</option>
              </select></label>
              <label>Username <input name="username" required maxLength={100} placeholder="namaakun" /></label>
              <label>URL profil <input name="profile_url" type="url" required placeholder="https://…" /></label>
              <label>Jumlah pengikut <input name="follower_count" type="number" min="0" step="1" /></label>
              <button type="submit">{busy ? "Menyimpan…" : "Tambah akun"}</button>
            </fieldset>
          </form>}
        </section>
      </>}
      <button type="button" onClick={() => void signOut()}>Sign out</button>
    </main>
  );
}
