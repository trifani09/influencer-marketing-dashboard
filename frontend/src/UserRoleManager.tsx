import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "./api";
import { apiRequest, useAuth } from "./Auth";
import type { UserRole } from "./routes";

type Account = {
  user_id: string;
  email: string;
  full_name: string | null;
  role: UserRole;
  created_at: string;
};

const roleDetails: Record<UserRole, { label: string; description: string }> = {
  superadmin: { label: "Superadmin", description: "Akses penuh dan wewenang mengelola semua role." },
  admin: { label: "Admin", description: "Mengelola dashboard, campaign, dan akun kreator." },
  creator: { label: "Creator", description: "Melengkapi profil dan melihat atau mendaftar campaign." },
};

export default function UserRoleManager({ userRole }: { userRole: UserRole }) {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [drafts, setDrafts] = useState<Record<string, UserRole>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string>();
  const [showInvite, setShowInvite] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<Account[]>("/api/v1/admin/user-roles", { signal });
      if (signal?.aborted) return;
      setAccounts(result.data);
      setDrafts(Object.fromEntries(result.data.map((account) => [account.user_id, account.role])));
    } catch (failure) {
      if (signal?.aborted) return;
      setError(failure instanceof ApiError && failure.status === 403
        ? "Role akunmu tidak diizinkan membuka pengelolaan user."
        : failure instanceof Error ? failure.message : "Daftar user gagal dimuat.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  async function saveRole(account: Account) {
    const role = drafts[account.user_id] ?? account.role;
    if (role === account.role) return;
    setSaving(account.user_id); setError(""); setNotice("");
    try {
      const result = await apiRequest<Account[]>("/api/v1/admin/user-roles", {
        method: "PATCH",
        body: { user_id: account.user_id, role },
      });
      setAccounts(result.data);
      setDrafts(Object.fromEntries(result.data.map((item) => [item.user_id, item.role])));
      setNotice(`Role ${account.email} berhasil diubah menjadi ${roleDetails[role].label}.`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Role gagal diperbarui.");
    } finally { setSaving(undefined); }
  }

  async function inviteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const email = String(form.get("email") ?? "").trim().toLowerCase();
    const name = String(form.get("name") ?? "").trim();
    const role = String(form.get("role") ?? "creator") as UserRole;
    setInviting(true); setError(""); setNotice("");
    try {
      const result = await apiRequest<Account[]>("/api/v1/admin/user-roles", {
        method: "POST", body: { email, name, role },
      });
      setAccounts(result.data);
      setDrafts(Object.fromEntries(result.data.map((account) => [account.user_id, account.role])));
      setShowInvite(false);
      setNotice(`Undangan berhasil dikirim ke ${email}.`);
      formElement.reset();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Undangan gagal dikirim.");
    } finally { setInviting(false); }
  }

  const superadmins = accounts.filter((account) => account.role === "superadmin").length;

  return (
    <section className="user-role-page">
      <div className="welcome-row compact-welcome">
        <div>
          <div className="eyebrow"><span className="eyebrow-mark">✳</span> WORKSPACE ACCESS</div>
          <h1>Users &amp; roles</h1>
          <p>Atur siapa yang dapat mengelola dashboard dan siapa yang dapat mendaftar campaign.</p>
        </div>
        <button className="button button-dark" onClick={() => setShowInvite((open) => !open)}>
          {showInvite ? "Tutup" : "+ Add account"}
        </button>
      </div>
      <div className="role-summary-grid">
        {(Object.keys(roleDetails) as UserRole[]).map((role) => (
          <article className="panel role-summary" key={role}>
            <h2>{roleDetails[role].label}</h2>
            <p>{roleDetails[role].description}</p>
          </article>
        ))}
      </div>
      <div className="sample-note">
        <strong>{accounts.length} akun</strong> · {superadmins} superadmin. Akun yang mendaftar otomatis menjadi creator sampai admin mengubah rolenya.
      </div>
      {notice && <p className="role-notice" role="status">{notice}</p>}
      {error && <p className="role-error" role="alert">{error}</p>}
      {showInvite && <form className="panel invite-account-form" onSubmit={inviteAccount}>
        <h2>Undang akun baru</h2>
        <p>Supabase akan mengirim email untuk menyelesaikan pendaftaran dan membuat password.</p>
        <fieldset disabled={inviting}>
          <label>Nama (opsional)<input name="name" maxLength={200} autoComplete="name" /></label>
          <label>Email<input name="email" type="email" required maxLength={320} autoComplete="email" /></label>
          <label>Role awal<select name="role" defaultValue="creator">
            <option value="creator">Creator</option>
            <option value="admin">Admin</option>
            {userRole === "superadmin" && <option value="superadmin">Superadmin</option>}
          </select></label>
          <div className="invite-actions">
            <button className="button button-dark" type="submit">{inviting ? "Mengirim undangan…" : "Kirim undangan"}</button>
            <button className="button button-outline" type="button" onClick={() => setShowInvite(false)}>Batal</button>
          </div>
        </fieldset>
      </form>}
      {loading ? <p role="status">Memuat akun…</p> : accounts.length === 0 ? <p>Belum ada akun.</p> : (
        <div className="panel role-table-wrap">
          <table className="role-table">
            <thead><tr><th>Nama / email</th><th>Terdaftar</th><th>Role</th><th>Aksi</th></tr></thead>
            <tbody>{accounts.map((account) => {
              const draft = drafts[account.user_id] ?? account.role;
              const editingOtherSuperadmin = account.role === "superadmin" && userRole !== "superadmin";
              const ownRow = account.user_id === user.id;
              const canAssignSuperadmin = userRole === "superadmin" || (superadmins === 0 && ownRow);
              return <tr key={account.user_id}>
                <td>
                  <strong>{account.full_name || account.email}</strong>
                  {account.full_name && <small>{account.email}</small>}
                  {ownRow && <small>Akun kamu</small>}
                </td>
                <td>{new Date(account.created_at).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })}</td>
                <td>
                  <select
                    aria-label={`Role untuk ${account.email}`}
                    value={draft}
                    disabled={editingOtherSuperadmin || saving === account.user_id}
                    onChange={(event) => setDrafts((current) => ({ ...current, [account.user_id]: event.target.value as UserRole }))}
                  >
                    {(Object.keys(roleDetails) as UserRole[]).map((role) => <option key={role} value={role} disabled={role === "superadmin" && !canAssignSuperadmin}>{roleDetails[role].label}</option>)}
                  </select>
                </td>
                <td>
                  <button
                    className="button button-dark role-save"
                    disabled={draft === account.role || saving === account.user_id || (ownRow && draft === "creator") || editingOtherSuperadmin}
                    onClick={() => void saveRole(account)}
                  >
                    {saving === account.user_id ? "Menyimpan…" : "Simpan"}
                  </button>
                </td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      )}
      <p className="role-access-note">Admin dapat mengatur role creator dan admin. Superadmin mengelola seluruh role. Jika belum ada superadmin, admin dapat menjadikan akunnya sendiri sebagai superadmin pertama. Akun sendiri tidak dapat diturunkan menjadi creator dari menu ini.</p>
    </section>
  );
}
