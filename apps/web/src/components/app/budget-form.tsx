"use client";
// Settings > Daily budget: the per-user cap that blocks new runs once today's spend reaches it.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useSetBudget, useUsage } from "@/hooks/queries";
import { formatCost } from "@/lib/format";

export function BudgetForm() {
  const usage = useUsage();
  const save = useSetBudget();
  const current = usage.data?.today.dailyBudgetUsd ?? null;
  const [value, setValue] = useState("");
  // Show the saved value once it loads (and after a save), without fighting the user's typing.
  useEffect(() => setValue(current === null ? "" : String(current)), [current]);

  if (usage.isLoading) return <Skeleton className="h-24" />;
  if (!usage.data) return <p className="text-muted-foreground">Couldn&apos;t load your spend.</p>;

  const trimmed = value.trim();
  const parsed = trimmed === "" ? null : Number(trimmed);
  const invalid = parsed !== null && (!Number.isFinite(parsed) || parsed < 0 || parsed > 100_000);
  const unchanged = parsed === current;

  const submit = (next: number | null) =>
    save.mutate(next, {
      onSuccess: () => toast.success(next === null ? "Daily budget removed" : `Daily budget set to ${formatCost(next)}`),
      onError: (err) => toast.error(err.message),
    });

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) submit(parsed);
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="daily-budget">Daily budget (USD)</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="daily-budget"
            inputMode="decimal"
            placeholder="No limit"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={invalid}
            aria-describedby="daily-budget-help"
            className="max-w-40 font-mono"
          />
          <Button type="submit" disabled={invalid || unchanged || save.isPending}>
            Save
          </Button>
          {current !== null && (
            <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => submit(null)}>
              Remove
            </Button>
          )}
        </div>
        <p id="daily-budget-help" className={invalid ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
          {invalid
            ? "Enter an amount from 0 to 100000, or leave it empty for no limit."
            : `Spent today: ${formatCost(usage.data.today.spentTodayUsd)}. Once today's spend (UTC) reaches the budget, new runs are refused until midnight UTC. Running runs finish; each run also has its own cost limit.`}
        </p>
      </div>
    </form>
  );
}
