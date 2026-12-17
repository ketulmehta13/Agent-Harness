"use client";
// Settings > Notifications: link a Telegram chat (approve/reject from the phone) and turn email on or off.
import { Check, ExternalLink, Send } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useNotificationActions, useNotifications } from "@/hooks/queries";
import type { TelegramLink } from "@/lib/api";

export function NotificationsForm() {
  const [link, setLink] = useState<TelegramLink | null>(null);
  const q = useNotifications(Boolean(link));
  const actions = useNotificationActions();
  const linked = q.data?.telegram.linked ?? false;

  // The bot got /start: stop polling and drop the used code.
  useEffect(() => {
    if (link && linked) {
      setLink(null);
      toast.success("Telegram linked");
    }
  }, [link, linked]);

  if (q.isLoading) return <Skeleton className="h-28" />;
  if (!q.data) return <p className="text-muted-foreground">Couldn&apos;t load your notification settings.</p>;
  const { telegram, email } = q.data;
  const fail = (err: Error) => toast.error(err.message);

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="text-sm font-medium">Telegram</p>
        {!telegram.available ? (
          <p className="text-xs text-muted-foreground">Not set up on this server (TELEGRAM_BOT_TOKEN).</p>
        ) : telegram.linked ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-sm">
              <Check className="size-4 text-primary" aria-hidden /> Linked. Approval requests come with Approve and Reject buttons.
            </span>
            <Button variant="ghost" size="sm" disabled={actions.unlink.isPending} onClick={() => actions.unlink.mutate(undefined, { onError: fail })}>
              Unlink
            </Button>
          </div>
        ) : link ? (
          <div className="space-y-2 text-sm">
            {link.url ? (
              <Button asChild size="sm">
                <a href={link.url} target="_blank" rel="noopener noreferrer">
                  Open the bot in Telegram <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
            ) : (
              <p>
                Send this to the bot: <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs break-all">/start {link.code}</code>
              </p>
            )}
            <p className="text-xs text-muted-foreground" aria-live="polite">
              Press Start in Telegram. This page updates once the bot has it. The code works once, until{" "}
              {new Date(link.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
            </p>
          </div>
        ) : (
          <Button size="sm" variant="outline" disabled={actions.link.isPending} onClick={() => actions.link.mutate(undefined, { onSuccess: setLink, onError: fail })}>
            <Send className="size-3.5" aria-hidden /> Link Telegram
          </Button>
        )}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center gap-2">
          <Checkbox
            id="notify-email"
            checked={email.enabled}
            disabled={!email.available || actions.setEmail.isPending}
            onCheckedChange={(v) => actions.setEmail.mutate(v === true, { onError: fail })}
          />
          <Label htmlFor="notify-email">Email me at {email.address}</Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {email.available ? "Approval requests, finished and failed runs, and budget stops." : "Not set up on this server (SMTP_URL)."}
        </p>
      </div>
    </div>
  );
}
