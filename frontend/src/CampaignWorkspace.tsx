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
type Question = { id: string; title: string; description?: string | null; kind: string; required: boolean; options: string[] };
type Deliverable = { id: string; platform: string; description: string; quantity: number; creator_fee: number; currency: string; deadline: string };
type ApplicationForm = { campaign_id: string; status: string; currency: string; campaign_questions: Question[]; campaign_deliverable_options: Deliverable[] };
type SocialAccount = { id: string; platform: string; username: string; profile_url: string; follower_count: number | null };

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
  const [formCampaign, setFormCampaign] = useState<string>();
  const [questionJson, setQuestionJson] = useState('[{"title":"Domisili","kind":"short_text","required":true,"display_order":1},{"title":"Ceritakan akun atau pengalaman yang relevan","kind":"long_text","required":true,"display_order":2}]');
  const [optionJson, setOptionJson] = useState('[{"platform":"instagram","description":"1 konten sesuai brief","quantity":1,"creator_fee":0,"currency":"IDR","deadline":"2027-01-31T23:59:00+07:00"}]');
  const [applicationForm, setApplicationForm] = useState<ApplicationForm>();
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState("");
  const [applicationAnswers, setApplicationAnswers] = useState<Record<string, string>>({});
  const [creatorProfileReady, setCreatorProfileReady] = useState(false);
  const [selectedDeliverables, setSelectedDeliverables] = useState<string[]>([]);
  const [applicationSubmitted, setApplicationSubmitted] = useState(false);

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

  useEffect(() => {
    if (!id || admin) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const [formResult, accountResult] = await Promise.all([
          apiRequest<ApplicationForm>(`/api/v1/campaigns/${encodeURIComponent(id)}/application-form`, { signal: controller.signal }),
          apiRequest<SocialAccount[]>("/api/v1/creator/profile/social-accounts", { signal: controller.signal }).catch(() => ({ data: [] as SocialAccount[] })),
        ]);
        if (controller.signal.aborted) return;
        setApplicationForm(formResult.data);
        setAccounts(accountResult.data);
        setSelectedAccount(accountResult.data[0]?.id ?? "");
        setApplicationAnswers(Object.fromEntries(formResult.data.campaign_questions.map((question) => [question.id, ""])));
        try {
          await apiRequest("/api/v1/creator/profile", { signal: controller.signal });
          if (!controller.signal.aborted) setCreatorProfileReady(true);
        } catch (failure) {
          if (failure instanceof ApiError && failure.status === 404) setCreatorProfileReady(false);
          else throw failure;
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Form pendaftaran gagal dimuat.");
      }
    })();
    return () => controller.abort();
  }, [id, admin, revision]);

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

  async function configureForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!formCampaign) return;
    let questions: unknown;
    let options: unknown;
    try { questions = JSON.parse(questionJson); options = JSON.parse(optionJson); }
    catch { setError("JSON pertanyaan atau deliverables belum valid."); return; }
    await mutate(() => apiRequest(`/api/v1/campaigns/${encodeURIComponent(formCampaign)}/application-form`, {
      method: "PUT", body: { questions, options },
    }), "Form pendaftaran tersimpan.");
    setFormCampaign(undefined);
  }

  async function saveCreatorProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    await mutate(() => apiRequest("/api/v1/creator/profile", { method: "PATCH", body: {
      full_name: String(form.get("full_name") ?? "").trim(), email: String(form.get("email") ?? "").trim(),
      location: String(form.get("location") ?? "").trim(), niche: String(form.get("niche") ?? "").trim(),
    } }), "Profil kreator tersimpan.");
    setCreatorProfileReady(true);
  }

  async function addSocialAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const result = await apiRequest<SocialAccount>("/api/v1/creator/profile/social-accounts", { method: "POST", body: {
        platform: String(form.get("platform")), username: String(form.get("username")).replace(/^@/, ""),
        profile_url: String(form.get("profile_url")), follower_count: Number(form.get("follower_count") || 0),
      } });
      setAccounts((current) => [...current, result.data]); setSelectedAccount(result.data.id); setNotice("Akun sosial tersimpan.");
      event.currentTarget.reset();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Akun gagal disimpan."); }
  }

  async function submitApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id || !selectedAccount) return;
    await mutate(() => apiRequest("/api/v1/applications", { method: "POST", body: {
      campaign_id: id, social_account_id: selectedAccount, answers: applicationAnswers, deliverable_ids: selectedDeliverables, attachments: [],
    } }), "Pendaftaran berhasil dikirim.");
    setApplicationSubmitted(true);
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
          {id && !admin && applicationForm && !applicationSubmitted && <>
            {!creatorProfileReady && <form className="panel" onSubmit={saveCreatorProfile}>
              <h3>Profil kreator</h3>
              <label>Nama lengkap <input name="full_name" required /></label>
              <label>Email <input type="email" name="email" required /></label>
              <label>Domisili <input name="location" /></label>
              <label>Niche <input name="niche" /></label>
              <button>Simpan profil</button>
            </form>}
            {!accounts.length && <form className="panel" onSubmit={addSocialAccount}>
              <h3>Akun sosial untuk pendaftaran</h3>
              <label>Platform <select name="platform"><option value="instagram">Instagram</option><option value="tiktok">TikTok</option><option value="youtube">YouTube</option><option value="facebook">Facebook</option><option value="threads">Threads</option></select></label>
              <label>Username <input name="username" required placeholder="namaakun" /></label>
              <label>URL profil <input name="profile_url" type="url" required placeholder="https://..." /></label>
              <label>Jumlah pengikut <input name="follower_count" type="number" min="0" /></label>
              <button>Simpan akun</button>
            </form>}
            <form className="panel" onSubmit={submitApplication}>
              <h3>Formulir pendaftaran</h3>
              {accounts.length > 0 && <label>Akun sosial
                <select value={selectedAccount} onChange={(event) => setSelectedAccount(event.target.value)}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.platform} · @{account.username}</option>)}</select>
              </label>}
              {applicationForm.campaign_questions.map((question) => <label key={question.id}>{question.title}{question.required ? " *" : ""}
                {question.description && <small>{question.description}</small>}
                {question.kind === "long_text" ? <textarea required={question.required} value={applicationAnswers[question.id] ?? ""} onChange={(event) => setApplicationAnswers((value) => ({ ...value, [question.id]: event.target.value }))} />
                  : question.kind === "multiple_choice" ? <span>{question.options.map((choice) => {
                    const chosen = (() => { try { return JSON.parse(applicationAnswers[question.id] || "[]") as string[]; } catch { return []; } })();
                    return <label key={choice}><input type="checkbox" checked={chosen.includes(choice)} onChange={(event) => setApplicationAnswers((value) => ({ ...value, [question.id]: JSON.stringify(event.target.checked ? [...chosen, choice] : chosen.filter((item) => item !== choice)) }))} /> {choice}</label>;
                  })}</span>
                  : question.options?.length ? <select required={question.required} value={applicationAnswers[question.id] ?? ""} onChange={(event) => setApplicationAnswers((value) => ({ ...value, [question.id]: event.target.value }))}><option value="">Pilih jawaban</option>{question.options.map((choice) => <option key={choice}>{choice}</option>)}</select>
                  : <input required={question.required} type={question.kind === "number" ? "number" : question.kind === "date" ? "date" : question.kind === "url" ? "url" : "text"} value={applicationAnswers[question.id] ?? ""} onChange={(event) => setApplicationAnswers((value) => ({ ...value, [question.id]: event.target.value }))} />}
              </label>)}
              {!!applicationForm.campaign_deliverable_options.length && <fieldset><legend>Pilihan deliverable (opsional)</legend>{applicationForm.campaign_deliverable_options.map((option) => <label key={option.id}><input type="checkbox" checked={selectedDeliverables.includes(option.id)} onChange={(event) => setSelectedDeliverables((current) => event.target.checked ? [...current, option.id] : current.filter((value) => value !== option.id))} /> {option.platform}: {option.description} · {option.creator_fee} {option.currency}</label>)}</fieldset>}
              <button disabled={!accounts.length || busy}>Kirim pendaftaran</button>
            </form>
          </>}
          {id && applicationSubmitted && <p role="status">Pendaftaran berhasil dikirim. Admin Noor Creative akan meninjau aplikasimu.</p>}
          {!admin && !id && <a href={`/creator/campaigns/${encodeURIComponent(campaign.campaign_id)}`}>Lihat detail</a>}
          {admin && <>
            <p>Status: {campaign.status}</p>
            <button disabled={busy} onClick={() => { setEditing(campaign); setEditorVersion((value) => value + 1); }}>Edit</button>
            {["draft", "registration_closed"].includes(campaign.status) &&
              <button disabled={busy || !campaign.registration_start || !campaign.registration_deadline}
                onClick={() => changeRegistration(campaign, "publish")}>Publish</button>}
            {campaign.status === "registration_open" &&
              <button disabled={busy} onClick={() => changeRegistration(campaign, "close")}>Tutup pendaftaran</button>}
            <button disabled={busy} onClick={() => { setFormCampaign(campaign.campaign_id); setError(""); }}>Atur form pendaftaran</button>
          </>}
        </article>
      ))}
      {admin && formCampaign && <form className="panel" onSubmit={configureForm}>
        <h2>Form pendaftaran campaign</h2>
        <p>Isi pertanyaan dan deliverables sebagai JSON array. Form terkunci otomatis setelah aplikasi pertama masuk.</p>
        <label>Pertanyaan<textarea rows={8} value={questionJson} onChange={(event) => setQuestionJson(event.target.value)} /></label>
        <label>Deliverables<textarea rows={8} value={optionJson} onChange={(event) => setOptionJson(event.target.value)} /></label>
        <button disabled={busy}>Simpan form</button><button type="button" onClick={() => setFormCampaign(undefined)}>Batal</button>
      </form>}
      {!id && <nav aria-label="Halaman campaign">
        <button disabled={page === 1 || loading || busy} onClick={() => setPage(page - 1)}>Sebelumnya</button>
        <span> Halaman {page} </span>
        <button disabled={rows.length < 25 || loading || busy} onClick={() => setPage(page + 1)}>Berikutnya</button>
      </nav>}
    </main>
  );
}
