export const adminRoutes = {
  Overview: "/admin",
  Influencers: "/admin/influencers",
  Campaigns: "/admin/campaigns",
  OpenCampaigns: "/admin/open-campaigns",
  Users: "/admin/users",
  Calculator: "/admin/calculator",
  Settings: "/admin/settings",
  Import: "/admin/import",
} as const;

export type AdminPage = keyof typeof adminRoutes;
export type Role = "admin" | "creator";
export type UserRole = "admin" | "superadmin" | "creator";

export function resolveRoute(path: string, role: Role) {
  if (path === "/") return { kind: "home" } as const;
  if ((role === "creator" && /^\/admin(?:\/|$)/.test(path)) ||
      (role === "admin" && /^\/creator(?:\/|$)/.test(path))) {
    return { kind: "forbidden" } as const;
  }
  const page = (Object.keys(adminRoutes) as AdminPage[]).find((key) => adminRoutes[key] === path);
  if (page) return { kind: "admin", page } as const;
  if (path === "/creator" || path === "/creator/profile") return { kind: "creator" } as const;
  if (path === "/creator/campaigns") return { kind: "campaigns" } as const;
  const campaign = /^\/creator\/campaigns\/([^/]+)$/.exec(path);
  if (campaign) return { kind: "campaigns", id: campaign[1] } as const;
  return { kind: "not-found" } as const;
}
