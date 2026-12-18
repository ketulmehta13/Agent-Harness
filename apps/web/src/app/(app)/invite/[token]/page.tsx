"use client";
// Invite link landing (feature 16): shows which workspace and role, then joins it. Signed-out visitors
// are sent to log in first and come back here (the (app) layout remembers the path).
import { Users } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAcceptInvite, useInvitePreview } from "@/hooks/workspaces";
import { ApiError } from "@/lib/api";
import { clearSession, useSession } from "@/lib/session";

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const preview = useInvitePreview(token);
  const accept = useAcceptInvite(token);
  const session = useSession();
  const router = useRouter();

  let body: React.ReactNode;
  if (preview.isLoading) body = <Skeleton className="h-24" />;
  else if (!preview.data)
    body = (
      <div className="space-y-3">
        <p className="text-muted-foreground">{preview.error instanceof ApiError && preview.error.status === 404 ? "This invite link isn't valid. Ask for a new one." : "Couldn't load this invite."}</p>
        <Link href="/runs" className="text-sm text-primary underline-offset-4 hover:underline">
          Go to your runs
        </Link>
      </div>
    );
  else {
    const i = preview.data;
    const wrongAccount = session?.email.toLowerCase() !== i.email;
    body = (
      <div className="space-y-4">
        <p>
          You&apos;re invited to <strong>{i.workspace.name}</strong> as <span className="capitalize">{i.role}</span>.
        </p>
        {i.accepted ? (
          <p className="text-sm text-muted-foreground">This invite was already used.</p>
        ) : i.expired ? (
          <p className="text-sm text-muted-foreground">This invite has expired. Ask the workspace owner for a new one.</p>
        ) : wrongAccount ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              It&apos;s for {i.email}, and you&apos;re signed in as {session?.email}. Sign in with that account to accept it.
            </p>
            {/* Signing out sends the (app) layout to /login, remembering this page to come back to. */}
            <Button variant="outline" onClick={() => clearSession()}>
              Switch account
            </Button>
          </div>
        ) : (
          <Button
            disabled={accept.isPending}
            onClick={() =>
              accept.mutate(undefined, {
                onSuccess: (r) => {
                  toast.success(`You joined ${r.workspace.name}`);
                  router.replace("/runs");
                },
                onError: (err) => toast.error(err.message),
              })
            }
          >
            Join {i.workspace.name}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md py-16">
      <div className="surface space-y-4 p-6">
        <div className="flex items-center gap-2">
          <Users className="size-4 text-primary" aria-hidden />
          <h1 className="text-lg font-semibold">Workspace invite</h1>
        </div>
        {body}
      </div>
    </div>
  );
}
