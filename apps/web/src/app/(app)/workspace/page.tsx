"use client";
// Members and invites of the active workspace (feature 16). Owners change roles, remove people and make
// invite links; everyone sees who is in the workspace and can leave a team workspace.
import { ROLES, type Role } from "@harness/shared/workspace";
import { Copy, Link2, UserMinus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkspaceSecrets } from "@/components/app/workspace-secrets";
import { useActiveWorkspace, useInvites, useMembers, useSwitchWorkspace, useWorkspaceActions, useWorkspaces } from "@/hooks/workspaces";
import { useSession } from "@/lib/session";

const ROLE_HELP: Record<Role, string> = {
  viewer: "Sees runs, agents and templates. Can't change anything.",
  member: "Starts and stops runs, edits agents.",
  approver: "Member, and answers approval requests.",
  owner: "Approver, and manages members and invites.",
};

function RoleSelect({ value, onChange, disabled, id }: { value: Role; onChange: (r: Role) => void; disabled?: boolean; id?: string }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as Role)} disabled={disabled ?? false}>
      <SelectTrigger id={id} className="h-8 w-32 capitalize" aria-label="Role">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ROLES.map((r) => (
          <SelectItem key={r} value={r} className="capitalize">
            {r}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export default function WorkspacePage() {
  const { active, isLoading } = useActiveWorkspace();
  if (isLoading) return <Skeleton className="h-64" />;
  if (!active) return <p className="py-20 text-center text-muted-foreground">Couldn&apos;t load your workspaces.</p>;
  const owner = active.role === "owner";
  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader
        title={active.name}
        description={active.personal ? "Your personal workspace: only you can see it." : `Members, invites and secrets. You are ${active.role === "owner" || active.role === "approver" ? "an" : "a"} ${active.role}.`}
      />
      {owner && !active.personal && <Rename key={active.id} id={active.id} name={active.name} />}
      <Members wsId={active.id} owner={owner} personal={active.personal} />
      <WorkspaceSecrets key={`secrets-${active.id}`} wsId={active.id} owner={owner} />
      {owner && !active.personal && <Invites wsId={active.id} />}
      {active.personal && (
        <p className="surface p-5 text-sm text-muted-foreground">
          To work with others, make a team workspace from the workspace menu in the sidebar, then invite people here.
        </p>
      )}
    </div>
  );
}

function Rename({ id, name }: { id: string; name: string }) {
  const [value, setValue] = useState(name);
  const { rename } = useWorkspaceActions(id);
  return (
    <form
      className="surface flex flex-wrap items-end gap-2 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        rename.mutate(value.trim(), { onSuccess: () => toast.success("Renamed"), onError: (err) => toast.error(err.message) });
      }}
    >
      <div className="min-w-48 flex-1 space-y-1.5">
        <Label htmlFor="ws-rename">Workspace name</Label>
        <Input id="ws-rename" value={value} maxLength={80} onChange={(e) => setValue(e.target.value)} />
      </div>
      <Button type="submit" variant="outline" disabled={!value.trim() || value.trim() === name || rename.isPending}>
        Save
      </Button>
    </form>
  );
}

function Members({ wsId, owner, personal }: { wsId: string; owner: boolean; personal: boolean }) {
  const q = useMembers(wsId);
  const actions = useWorkspaceActions(wsId);
  const session = useSession();
  const workspaces = useWorkspaces();
  const switchTo = useSwitchWorkspace();
  const fail = (err: Error) => toast.error(err.message);
  const leave = (userId: string) =>
    actions.remove.mutate(userId, {
      onSuccess: () => {
        const personalWs = workspaces.data?.items.find((w) => w.personal);
        if (personalWs) switchTo(personalWs);
        toast("You left the workspace");
      },
      onError: fail,
    });

  return (
    <section className="surface p-5" aria-label="Members">
      <h2 className="mb-3 text-sm font-semibold">Members</h2>
      {q.isLoading ? (
        <Skeleton className="h-24" />
      ) : !q.data ? (
        <p className="text-sm text-muted-foreground">Couldn&apos;t load members.</p>
      ) : (
        <ul className="divide-y">
          {q.data.items.map((m) => {
            const me = m.email === session?.email;
            return (
              <li key={m.userId} className="flex flex-wrap items-center gap-3 py-2.5">
                <span className="min-w-0 flex-1 truncate text-sm">
                  {m.email}
                  {me && <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>}
                </span>
                {owner && !personal ? (
                  <RoleSelect
                    value={m.role}
                    disabled={actions.setRole.isPending}
                    onChange={(role) => actions.setRole.mutate({ userId: m.userId, role }, { onSuccess: () => toast.success(`${m.email} is now ${role}`), onError: fail })}
                  />
                ) : (
                  <span className="text-xs capitalize text-muted-foreground">{m.role}</span>
                )}
                {!personal && (owner || me) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={me ? "Leave workspace" : `Remove ${m.email}`}
                    disabled={actions.remove.isPending}
                    onClick={() => {
                      if (!window.confirm(me ? "Leave this workspace?" : `Remove ${m.email} from this workspace?`)) return;
                      if (me) leave(m.userId);
                      else actions.remove.mutate(m.userId, { onSuccess: () => toast(`${m.email} removed`), onError: fail });
                    }}
                  >
                    <UserMinus className="size-3.5" aria-hidden />
                    {me ? "Leave" : "Remove"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Invites({ wsId }: { wsId: string }) {
  const q = useInvites(wsId, true);
  const actions = useWorkspaceActions(wsId);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [link, setLink] = useState<string | null>(null);
  const copy = (url: string) =>
    navigator.clipboard.writeText(url).then(
      () => toast.success("Link copied"),
      () => toast.error("Couldn't copy: select the link and copy it"),
    );

  return (
    <section className="surface space-y-4 p-5" aria-label="Invites">
      <div>
        <h2 className="text-sm font-semibold">Invite people</h2>
        <p className="text-xs text-muted-foreground">
          Makes a link for one email address, valid for 7 days. No email is sent: copy the link and pass it on. {ROLE_HELP[role]}
        </p>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          actions.invite.mutate(
            { email: email.trim(), role },
            {
              onSuccess: (r) => {
                setLink(r.url);
                setEmail("");
              },
              onError: (err) => toast.error(err.message),
            },
          );
        }}
      >
        <div className="min-w-48 flex-1 space-y-1.5">
          <Label htmlFor="invite-email">Email</Label>
          <Input id="invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@example.com" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="invite-role">Role</Label>
          <RoleSelect id="invite-role" value={role} onChange={setRole} />
        </div>
        <Button type="submit" disabled={!email.includes("@") || actions.invite.isPending}>
          <Link2 className="size-3.5" aria-hidden /> Make link
        </Button>
      </form>
      {link && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2.5" aria-live="polite">
          <code className="min-w-0 flex-1 break-all font-mono text-xs">{link}</code>
          <Button size="sm" variant="outline" onClick={() => copy(link)}>
            <Copy className="size-3.5" aria-hidden /> Copy
          </Button>
          <p className="w-full text-[11px] text-muted-foreground">Shown once. If it&apos;s lost, revoke it below and make a new one.</p>
        </div>
      )}
      <div>
        <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Pending</h3>
        {q.isLoading ? (
          <Skeleton className="h-10" />
        ) : !q.data?.items.length ? (
          <p className="text-sm text-muted-foreground">No pending invites.</p>
        ) : (
          <ul className="divide-y">
            {q.data.items.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{i.email}</span>
                <span className="text-xs capitalize text-muted-foreground">{i.role}</span>
                <span className="text-xs text-muted-foreground">until {new Date(i.expiresAt).toLocaleDateString()}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={actions.revoke.isPending}
                  onClick={() => actions.revoke.mutate(i.id, { onSuccess: () => toast("Invite revoked"), onError: (err) => toast.error(err.message) })}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
