"use client";
import { CalendarClock, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, PageHeader } from "@/components/page-header";
import { NewScheduleDialog } from "@/components/schedules/new-schedule-dialog";
import { Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAgents, useScheduleActions, useSchedules } from "@/hooks/queries";
import type { Schedule } from "@/lib/api";
import { describeCron, describeInterval } from "@/lib/cron";

function when(s: Schedule): string {
  if (s.cron) {
    const d = describeCron(s.cron);
    // Temporal runs cron in UTC; "Next run" is shown in local time, so say which is which.
    return d.ok ? `${d.text} UTC` : s.cron;
  }
  return s.intervalSeconds ? describeInterval(s.intervalSeconds) : "—";
}

export default function SchedulesPage() {
  const schedules = useSchedules();
  const agents = useAgents();
  const { remove } = useScheduleActions();
  const agentName = (id?: string) => (id ? (agents.data?.find((a) => a.id === id)?.name ?? "—") : "Default");

  const del = (s: Schedule) => {
    if (!window.confirm(`Delete this schedule?\n\n${s.task.slice(0, 120)}`)) return;
    remove.mutate(s.id, { onSuccess: () => toast.success("Schedule deleted"), onError: (err) => toast.error(err.message) });
  };

  return (
    <>
      <PageHeader title="Schedules" description="Runs that start on their own, on a cron or an interval." actions={<NewScheduleDialog />} />
      {schedules.isLoading ? (
        <div className="surface space-y-2 p-4">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-full" />
          ))}
        </div>
      ) : schedules.error ? (
        <p className="py-10 text-center text-muted-foreground">Couldn&apos;t load schedules: {schedules.error.message}</p>
      ) : !schedules.data?.items.length ? (
        <EmptyState icon={<CalendarClock className="size-5" />} title="No schedules yet" description="Schedule a task to run every morning, every hour, or on any cron." />
      ) : (
        <div className="surface overflow-hidden animate-in-up">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-full">Task</TableHead>
                <TableHead>When</TableHead>
                <TableHead className="hidden md:table-cell">Agent</TableHead>
                <TableHead className="hidden sm:table-cell">Next run</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {schedules.data.items.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="max-w-0">
                    <span className="block truncate">{s.task}</span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span title={s.cron}>{when(s)}</span>
                    {s.paused && <Pill className="ml-2">paused</Pill>}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{agentName(s.agentId)}</TableCell>
                  <TableCell className="hidden whitespace-nowrap text-muted-foreground sm:table-cell">{s.nextRunAt ? new Date(s.nextRunAt).toLocaleString() : "—"}</TableCell>
                  <TableCell>
                    <Button variant="ghost" size="icon" aria-label="Delete schedule" onClick={() => del(s)} disabled={remove.isPending}>
                      <Trash2 className="size-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
