"use client";
import { Inbox } from "lucide-react";
import Link from "next/link";
import { Markdown } from "@/components/markdown";
import { EmptyState, PageHeader } from "@/components/page-header";
import { Pill, StatusDot } from "@/components/status";
import { Skeleton } from "@/components/ui/skeleton";
import { useInbox } from "@/hooks/queries";
import { timeAgo } from "@/lib/format";

// One place for everything agents sent with send_to_user. Scheduled routines run while nobody
// watches a run page, so without this their single message would only be found by opening runs.
export default function MessagesPage() {
  const inbox = useInbox();

  return (
    <>
      <PageHeader title="Messages" description="What your agents sent you, including scheduled routines." />
      {inbox.isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      ) : inbox.error ? (
        <p className="py-10 text-center text-muted-foreground">Couldn&apos;t load messages: {inbox.error.message}</p>
      ) : !inbox.data?.items.length ? (
        <EmptyState icon={<Inbox className="size-5" />} title="No messages yet" description="When an agent calls send_to_user, the message shows up here." />
      ) : (
        <ul className="space-y-3">
          {inbox.data.items.map((m) => (
            <li key={m.id} className="surface animate-in-up p-4">
              <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Pill>{m.run.source}</Pill>
                <Link href={`/runs/${m.run.id}`} className="flex min-w-0 items-center gap-1.5 hover:text-foreground">
                  <StatusDot status={m.run.status} />
                  <span className="truncate">{m.run.task}</span>
                </Link>
                <time className="ml-auto shrink-0" dateTime={m.createdAt} title={new Date(m.createdAt).toLocaleString()}>
                  {timeAgo(m.createdAt)}
                </time>
              </div>
              <Markdown text={m.text} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
