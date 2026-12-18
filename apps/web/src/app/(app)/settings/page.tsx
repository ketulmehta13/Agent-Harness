"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Check, LogOut, Minus } from "lucide-react";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import { BudgetForm } from "@/components/app/budget-form";
import { LlmKeysForm } from "@/components/app/llm-keys-form";
import { NotificationsForm } from "@/components/app/notifications-form";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMe } from "@/hooks/queries";
import type { Me } from "@/lib/api";
import { clearSession } from "@/lib/session";
import { cn } from "@/lib/utils";

function Section({ id, title, description, children }: { id?: string; title: string; description: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 surface grid gap-4 p-5 lg:grid-cols-[14rem_minmax(0,1fr)] animate-in-up">
      <div className="space-y-1">
        <h2 className="font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <div>{children}</div>
    </section>
  );
}

function Row({ label, mono, children }: { label: string; mono?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b py-2.5 last:border-0">
      <span className={cn("text-muted-foreground", mono && "font-mono text-[13px]")}>{label}</span>
      <span className="text-right">{children}</span>
    </div>
  );
}

function Configured({ on }: { on: boolean }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm", on ? "text-success" : "text-muted-foreground")}>
      {on ? <Check className="size-4" /> : <Minus className="size-4" />}
      {on ? "Configured" : "Not set"}
    </span>
  );
}

// Booleans only: the API never sends key values to the browser (harness rule 4).
function Integrations({ i }: { i: NonNullable<Me["integrations"]> }) {
  return (
    <div>
      <Row label="LLM provider">
        <span className="font-mono text-sm">{i.llmProvider}</span>
      </Row>
      <Row label="GROQ_API_KEY" mono>
        <Configured on={i.groq} />
      </Row>
      <Row label="ANTHROPIC_API_KEY" mono>
        <Configured on={i.anthropic} />
      </Row>
      <Row label="Sandbox">
        <span className="font-mono text-sm">{i.sandbox}</span>
      </Row>
      <Row label="E2B_API_KEY" mono>
        <Configured on={i.e2b} />
      </Row>
      <Row label="GITHUB_WEBHOOK_SECRET" mono>
        <Configured on={i.githubWebhook} />
      </Row>
      <p className="pt-3 text-xs text-muted-foreground">Keys live in the server&apos;s .env. Change them there and restart the API and worker.</p>
    </div>
  );
}

export default function SettingsPage() {
  const me = useMe();
  const { theme, setTheme } = useTheme();
  const router = useRouter();
  const qc = useQueryClient();
  const signOut = () => {
    clearSession();
    qc.clear();
    router.replace("/login");
  };

  return (
    <>
      {/* Key/value rows: a capped width keeps each label near its value on wide screens. */}
      <div className="max-w-4xl">
      <PageHeader title="Settings" />
      <div className="space-y-4">
        <Section title="Profile" description="The account you signed in with.">
          {me.isLoading ? (
            <Skeleton className="h-16" />
          ) : me.data ? (
            <div>
              <Row label="Email">{me.data.user.email}</Row>
              <Row label="Member since">{new Date(me.data.user.createdAt).toLocaleDateString()}</Row>
            </div>
          ) : (
            <p className="text-muted-foreground">Couldn&apos;t load your profile.</p>
          )}
        </Section>
        <Section title="API keys" description="What the server is set up with. Values are never shown.">
          {me.isLoading ? <Skeleton className="h-40" /> : me.data?.integrations ? <Integrations i={me.data.integrations} /> : <p className="text-muted-foreground">Not reported by this server.</p>}
        </Section>
        <Section id="llm-keys" title="Your LLM keys" description="Use your own provider key. That spend is shown separately and not counted against your daily budget.">
          <LlmKeysForm />
        </Section>
        <Section id="budget" title="Daily budget" description="A spending cap across all your runs, reset at 00:00 UTC.">
          <BudgetForm />
        </Section>
        <Section id="notifications" title="Notifications" description="Hear about approvals and finished runs away from the dashboard.">
          <NotificationsForm />
        </Section>
        <Section title="Theme" description="Light by default. System follows your device.">
          <Tabs value={theme ?? "light"} onValueChange={setTheme}>
            <TabsList>
              <TabsTrigger value="light">Light</TabsTrigger>
              <TabsTrigger value="dark">Dark</TabsTrigger>
              <TabsTrigger value="system">System</TabsTrigger>
            </TabsList>
          </Tabs>
        </Section>
        <Section title="Session" description="Signing out clears this browser's token and cached data.">
          <Button variant="outline" onClick={signOut}>
            <LogOut className="size-4" />
            Sign out
          </Button>
        </Section>
      </div>
      </div>
    </>
  );
}
