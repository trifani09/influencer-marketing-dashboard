import { useEffect, useState } from "react";
import App from "./App";
import CampaignWorkspace from "./CampaignWorkspace";
import { ApiError } from "./api";
import { apiRequest, useAuth } from "./Auth";
import { adminRoutes, resolveRoute, type Role } from "./routes";
type Access =
  | { state: "loading" }
  | { state: "error"; error: unknown }
  | { state: "ready"; role: Role; needsProfile?: boolean };

function move(path: string, replace = false) {
  if (window.location.pathname === path) return;
  if (replace) window.history.replaceState(null, "", path);
  else window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export default function Workspace() {
  const { user } = useAuth();
  return <RoleWorkspace key={user.id} />;
}

function RoleWorkspace() {
  const { user, signOut } = useAuth();
  // Keep the current local URL through authentication. No redirect parameter is trusted.
  const [path, setPath] = useState(window.location.pathname);
  const [attempt, setAttempt] = useState(0);
  const [access, setAccess] = useState<Access>({ state: "loading" });

  useEffect(() => {
    const update = () => setPath(window.location.pathname);
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function resolveAccess() {
      try {
        const { data } = await apiRequest<{ id: string; role: Role }>("/api/v1/auth/me", { signal });
        if (data?.id !== user.id || (data.role !== "admin" && data.role !== "creator")) {
          throw new Error("The dashboard API could not verify your role.");
        }
        let needsProfile = false;
        if (data.role === "creator") {
          try {
            const profile = await apiRequest<{ full_name: string; email: string }>("/api/v1/creator/profile", { signal });
            needsProfile = !profile.data?.full_name?.trim() || !profile.data?.email?.trim();
          } catch (error) {
            if (!(error instanceof ApiError && error.status === 404)) throw error;
            needsProfile = true;
          }
        }
        if (!signal.aborted) setAccess({ state: "ready", role: data.role, needsProfile });
      } catch (error) {
        if (!signal.aborted) setAccess({ state: "error", error });
      }
    }
    void resolveAccess();
    return () => controller.abort();
  }, [attempt, user.id]);

  const home = access.state === "ready" ? `/${access.role}` : "/";
  useEffect(() => {
    if (path === "/" && home !== "/") move(home, true);
  }, [path, home]);

  if (access.state === "loading") return <main className="auth-loading" role="status">Checking workspace access…</main>;
  if (access.state === "error") {
    const { error } = access;
    const status = error instanceof ApiError ? error.status : 0;
    return (
      <main className="auth-loading">
        <h1>{status === 401 ? "Unauthorized" : status === 403 ? "Forbidden" : "Workspace access unavailable"}</h1>
        <p role="alert">{error instanceof Error ? error.message : "Could not verify workspace access."}</p>
        {status !== 401 && <button onClick={() => {
          setAccess({ state: "loading" });
          setAttempt((value) => value + 1);
        }}>Try again</button>}
        <button onClick={() => void signOut()}>{status === 401 ? "Return to sign in" : "Sign out"}</button>
      </main>
    );
  }

  const route = resolveRoute(path, access.role);
  if (route.kind === "forbidden" || route.kind === "not-found") {
    return (
      <main className="auth-loading">
        <h1>{route.kind === "forbidden" ? "Forbidden" : "Page not found"}</h1>
        <a href={home}>Return to your workspace</a>
      </main>
    );
  }
  if (route.kind === "home") return null;
  if (route.kind === "admin") {
    if (route.page === "OpenCampaigns") return <CampaignWorkspace admin />;
    return <App page={route.page} setPage={(page) => move(adminRoutes[page])} />;
  }
  if (route.kind === "campaigns") return <CampaignWorkspace key={route.id ?? "list"} id={route.id} />;
  return (
    <main className="auth-loading">
      <nav aria-label="Creator workspace">
        <a href="/creator" aria-current={path === "/creator" ? "page" : undefined}>Overview</a>{" · "}
        <a href="/creator/profile" aria-current={path === "/creator/profile" ? "page" : undefined}>My profile</a>
        {" · "}<a href="/creator/campaigns">Campaigns</a>
      </nav>
      <h1>{path === "/creator/profile" ? "My profile" : "Creator workspace"}</h1>
      <p>{access.needsProfile ? "Your creator profile is incomplete. Profile editing is not available yet." : "Your creator profile is on file."}</p>
      <button onClick={() => void signOut()}>Sign out</button>
    </main>
  );
}
