// Audit log (feature 18): the actions the harness records, grouped for the /audit filters.
// Shared by the API (writes and filters), the worker (writes) and the dashboard (labels).

export const AUDIT_ACTIONS = {
  run: {
    "run.start": "Started a run",
    "run.fork": "Forked a run",
    "run.replay": "Replayed a run",
    "run.cancel": "Stopped a run",
    "run.takeover": "Took over the desktop",
    "run.handback": "Handed the desktop back",
  },
  approval: {
    "approval.request": "Run asked for approval",
    "approval.decide": "Answered an approval",
    "approval.resolve": "Approval closed",
    "approval.undelivered": "Approval answer not delivered",
  },
  settings: {
    "agent.create": "Created an agent",
    "agent.update": "Changed an agent",
    "connector.create": "Added a connector",
    "connector.update": "Changed a connector",
    "connector.delete": "Removed a connector",
    "schedule.create": "Created a schedule",
    "schedule.delete": "Deleted a schedule",
    "budget.update": "Changed the daily budget",
    "notifications.update": "Changed notifications",
    "telegram.link": "Started Telegram linking",
    "telegram.unlink": "Unlinked Telegram",
    "llm_key.set": "Saved an LLM key",
    "llm_key.delete": "Removed an LLM key",
    "workspace.create": "Created a workspace",
    "workspace.rename": "Renamed the workspace",
    "voice_key.create": "Created a voice key",
    "voice_key.revoke": "Revoked a voice key",
  },
  secret: {
    "secret.set": "Saved a secret",
    "secret.delete": "Deleted a secret",
    "secret.use": "A run used secrets",
  },
  marketplace: {
    "template.create": "Created a template",
    "template.delete": "Deleted a template",
    "marketplace.publish": "Published to the marketplace",
    "marketplace.unpublish": "Unpublished from the marketplace",
    "marketplace.copy": "Copied from the marketplace",
  },
  membership: {
    "invite.create": "Invited someone",
    "invite.revoke": "Revoked an invite",
    "invite.accept": "Joined by invite",
    "member.role": "Changed a role",
    "member.remove": "Removed a member",
    "member.leave": "Left the workspace",
  },
} as const;

export type AuditCategory = keyof typeof AUDIT_ACTIONS;
export type AuditAction = { [C in AuditCategory]: keyof (typeof AUDIT_ACTIONS)[C] }[AuditCategory];
export const AUDIT_CATEGORIES = Object.keys(AUDIT_ACTIONS) as AuditCategory[];

export function auditActionsIn(category: AuditCategory): AuditAction[] {
  return Object.keys(AUDIT_ACTIONS[category]) as AuditAction[];
}

export function auditLabel(action: string): string {
  for (const c of AUDIT_CATEGORIES) {
    const label = (AUDIT_ACTIONS[c] as Record<string, string>)[action];
    if (label) return label;
  }
  return action;
}
