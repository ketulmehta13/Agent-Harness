"use client";
// Feature grid: bento layout after MotionSites "Autobento", React Bits SpotlightCard for the hover
// glow (its surface/border/shadow vars are pointed at Archly tokens), our Reveal for scroll-in.
import { Brain, CalendarClock, Hand, Monitor, Radio, ShieldCheck } from "lucide-react";
import { useTheme } from "next-themes";
import SpotlightCard from "@/components/reactbits/SpotlightCard";
import { useMounted } from "@/lib/use-mounted";
import { Reveal } from "./reveal";

const FEATURES = [
  {
    icon: ShieldCheck,
    title: "Durable runs",
    text: "Runs are Temporal workflows. Kill the worker mid-step and the run picks up where it stopped, without redoing finished work.",
    wide: true,
  },
  { icon: Monitor, title: "Own computer per agent", text: "Each run gets an isolated sandbox with git and Python. Nothing runs on your host." },
  { icon: Radio, title: "Live streaming", text: "Thoughts, tool calls and terminal output stream to the dashboard as they happen." },
  {
    icon: Hand,
    title: "Human approval",
    text: "Irreversible tools like git push pause the run until you approve. If nobody answers in time, the action is blocked.",
    wide: true,
  },
  {
    icon: CalendarClock,
    title: "Triggers & schedules",
    text: "Kick off runs from GitHub webhooks, cron expressions or fixed intervals, and get results sent back to you.",
    wide: true,
  },
  { icon: Brain, title: "Memory", text: "Agents keep notes across runs and threads, and compact long histories so context stays small." },
];
// Bento rows at lg (3 cols): [wide, 1] [1, wide] [wide, 1] - widths sum to 9, so no holes.

export function Features() {
  const { resolvedTheme } = useTheme();
  const dark = useMounted() && resolvedTheme === "dark"; // server renders light; dark applies after hydration
  return (
    <section id="features" className="scroll-mt-20 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-5 lg:px-8">
        <Reveal className="mx-auto max-w-2xl text-center">
          <p className="text-sm font-medium text-primary">Features</p>
          <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Everything an always-on agent needs</h2>
        </Reveal>

        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f, i) => (
            <Reveal key={f.title} delay={(i % 3) * 80} className={f.wide ? "lg:col-span-2" : ""}>
              <SpotlightCard
                theme={dark ? "dark" : "light"}
                spotlightColor={dark ? "rgba(111, 124, 255, 0.22)" : "rgba(67, 83, 255, 0.14)"}
                className="h-full rounded-xl! border p-6!"
                style={
                  {
                    "--spotlight-card-surface": "var(--card)",
                    "--spotlight-card-border": "var(--border)",
                    "--spotlight-card-shadow": "var(--shadow-surface)",
                  } as React.CSSProperties
                }
              >
                <span className="grid size-10 place-items-center rounded-lg bg-accent text-primary">
                  <f.icon className="size-5" aria-hidden />
                </span>
                <h3 className="mt-5 text-base font-semibold">{f.title}</h3>
                <p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">{f.text}</p>
              </SpotlightCard>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}
