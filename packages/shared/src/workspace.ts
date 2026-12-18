// Workspace roles (feature 16), shared by the API's permission checks and the dashboard's role-aware UI.
// Ordered: each role can do everything the roles before it can.
//   viewer   read only
//   member   start and stop runs, edit agents and templates
//   approver also answer approvals
//   owner    also manage members, invites and the workspace
export const ROLES = ["viewer", "member", "approver", "owner"] as const;
export type Role = (typeof ROLES)[number];

export const isRole = (v: unknown): v is Role => typeof v === "string" && (ROLES as readonly string[]).includes(v);

export function roleAtLeast(role: Role | null | undefined, min: Role): boolean {
  return role != null && ROLES.indexOf(role) >= ROLES.indexOf(min);
}

/** Header the dashboard sends with the active workspace; absent = the user's personal workspace. */
export const WORKSPACE_HEADER = "x-workspace-id";
export const INVITE_TTL_DAYS = 7;
