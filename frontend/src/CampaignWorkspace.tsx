import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "./api";
import { apiRequest } from "./Auth";

type Campaign = {
  campaign_id: string;
  name: string;
  brand: string;
  objective: string;
  description: string | null;
  brief: string | null;
  registration_start: string | null;
  registration_deadline: string | null;
  platforms: string[];
  status: string;
};

function jakartaInput(value: string | null) {
  return value ? new Date(new Date(value).getTime() + 7 * 3600000).toISOString().slice(0, 16) : "";
}

export default function CampaignWorkspace({ admin = false, id }: { admin?: boolean; id?: string }) {
  const [rows, setRows] = useState<Campaign[]>([]);
  const [editing, setEditing] = useState<Campaign>();
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editorVersion, setEditorVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      setLoading(true);
      setError("");
      setRows([]);
      try {
        const data = id
          ? [(await apiRequest<Campaign>(`/api/v1/campaigns/${id}`, { signal })).data]
          : (await apiRequest<Campaign[]>(`/api/v1/campaigns?page=${page}&limit=25`, { signal })).data;
        if (!signal.aborted) setRows(data);
      } catch (failure) {
        if (!signal.aborted) setError(failure instanceof ApiError && failure.status === 404
          ? "Campaign tidak ditemukan atau pendaftaran sudah ditutup."
          : failure instanceof Error ? failure.message : "Campaign gagal dimuat.");
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [id, page, revision]);

  async function mutate(operation: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await operation();
      setEditing(undefined);
      setEditorVersion((value) => value + 1);
      setNotice(message);
      setRevision((value) => value + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Perubahan gagal disimpan.");
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "").trim();
    const date = (name: string) => value(name) ? `${value(name)}:00+07:00` : null;
    const body = {
      name: value("name"), brand: value("brand"), objective: value("objective"),
      description: value("description") || null, brief: value("brief") || null,
      platforms: [...new Set(value("platforms").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean))],
      registration_start: date("registration_start"),
      registration_deadline: date("registration_deadline"),
    };
    void mutate(
      () => editing
        ? apiRequest(`/api/v1/campaigns/${encodeURIComponent(editing.campaign_id)}`, { method: "PATCH", body })
        : apiRequest("/api/v1/campaigns", { method: "POST", body }),
      editing ? "Campaign diperbarui." : "Draft dibuat.",
    );
  }

  function changeRegistration(campaign: Campaign, action: "publish" | "close") {
    void mutate(
      () => apiRequest(`/api/v1/campaigns/${encodeURIComponent(campaign.campaign_id)}/${action}`, { method: "POST" }),
      action === "publish" ? "Campaign dipublikasikan sesuai jadwal pendaftaran." : "Pendaftaran ditutup.",
    );
  }

  return (
    <main className="campaign-workspace">
      <nav aria-label="Navigasi campaign">
        <a href={admin ? "/admin" : "/creator"}>Dashboard</a>
        {id && <> · <a href="/creator/campaigns">Semua campaign</a></>}
      </nav>
      <h1>{admin ? "Public Campaigns" : id ? "Detail campaign" : "Campaign terbuka"}</h1>
      {admin && (
        <form key={editorVersion} onSubmit={save} className="panel">
          <fieldset disabled={busy}>
            <legend>{editing ? `Edit ${editing.name}` : "Buat draft campaign"}</legend>
            <label>Nama <input name="name" required maxLength={200} defaultValue={editing?.name} /></label>
            <label>Brand <input name="brand" required maxLength={200} defaultValue={editing?.brand} /></label>
            <label>Tujuan <input name="objective" required maxLength={200} defaultValue={editing?.objective} /></label>
            <label>Deskripsi <textarea name="description" defaultValue={editing?.description ?? ""} /></label>
            <label>Brief publik <textarea name="brief" defaultValue={editing?.brief ?? ""} /></label>
            <label>Platform (pisahkan dengan koma) <input name="platforms" defaultValue={editing?.platforms.join(", ")} /></label>
            <label>Pendaftaran dibuka (WIB) <input type="datetime-local" name="registration_start" defaultValue={jakartaInput(editing?.registration_start ?? null)} /></label>
            <label>Batas pendaftaran (WIB) <input type="datetime-local" name="registration_deadline" defaultValue={jakartaInput(editing?.registration_deadline ?? null)} /></label>
            <button type="submit">Simpan {editing ? "perubahan" : "draft"}</button>
            {editing && <button type="button" onClick={() => { setEditing(undefined); setEditorVersion((value) => value + 1); }}>Batal edit</button>}
          </fieldset>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">Memuat campaign…</p>}
      {!loading && !error && !rows.length && <p>Tidak ada campaign di halaman ini.</p>}
      {rows.map((campaign) => (
        <article className="panel" key={campaign.campaign_id}>
          <h2>{campaign.name}</h2>
          <p>{campaign.brand} · {campaign.platforms.join(", ") || "Platform belum ditentukan"}</p>
          <p>{campaign.description || campaign.objective}</p>
          {campaign.registration_deadline && <p>Batas pendaftaran: {jakartaInput(campaign.registration_deadline).replace("T", " ")} WIB</p>}
          {id && campaign.brief && <p>{campaign.brief}</p>}
          {id && <p>Formulir pengajuan campaign belum tersedia di dashboard ini.</p>}
          {!admin && !id && <a href={`/creator/campaigns/${encodeURIComponent(campaign.campaign_id)}`}>Lihat detail</a>}
          {admin && <>
            <p>Status: {campaign.status}</p>
            <button disabled={busy} onClick={() => { setEditing(campaign); setEditorVersion((value) => value + 1); }}>Edit</button>
            {["draft", "registration_closed"].includes(campaign.status) &&
              <button disabled={busy || !campaign.registration_start || !campaign.registration_deadline}
                onClick={() => changeRegistration(campaign, "publish")}>Publish</button>}
            {campaign.status === "registration_open" &&
              <button disabled={busy} onClick={() => changeRegistration(campaign, "close")}>Tutup pendaftaran</button>}
          </>}
        </article>
      ))}
      {!id && <nav aria-label="Halaman campaign">
        <button disabled={page === 1 || loading || busy} onClick={() => setPage(page - 1)}>Sebelumnya</button>
        <span> Halaman {page} </span>
        <button disabled={rows.length < 25 || loading || busy} onClick={() => setPage(page + 1)}>Berikutnya</button>
      </nav>}
    </main>
  );
}
