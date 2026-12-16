// "How it works": the 4-part flow as connected cards (card rhythm after MotionSites "Falcon").
// Connectors are our own: a dashed line with a travelling dot (.flow-dot in globals.css), horizontal
// on desktop and vertical on phones. Reduced motion stops the dot via the global animation rule.
import { Box, Cpu, Webhook, Workflow } from "lucide-react";
import { Reveal } from "./reveal";

const STEPS = [
  {
    icon: Webhook,
    title: "Triggers",
    text: "Start a run from the dashboard, a GitHub webhook, a cron schedule or a chat thread.",
    tag: "dashboard · webhook · cron",
  },
  {
    icon: Cpu,
    title: "Harness",
    text: "Builds the prompt, picks tools, enforces step, token and time budgets, and gates risky tools behind approval.",
    tag: "budgets · approvals · memory",
  },
  {
    icon: Workflow,
    title: "Temporal",
    text: "Every model call and tool call is a checkpointed activity. A crash or deploy resumes from the last step.",
    tag: "durable · retried · idempotent",
  },
  {
    icon: Box,
    title: "MicroVM sandbox",
    text: "Commands run in the agent's own isolated machine (E2B, or Docker in dev), with network denied by default.",
    tag: "isolated · allowlisted",
  },
];

export function HowItWorks() {
  return (
    <section id="how-it-works" className="scroll-mt-20 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-5 lg:px-8">
        <Reveal className="mx-auto max-w-2xl text-center">
          <p className="text-sm font-medium text-primary">How it works</p>
          <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">From trigger to sandbox, every step survives</h2>
          <p className="mt-4 text-muted-foreground">
            The model only reasons. The harness does everything else: scheduling, safety, retries and the machine it runs on.
          </p>
        </Reveal>

        <ol className="mt-14 grid gap-0 lg:grid-cols-4 lg:gap-0">
          {STEPS.map((s, i) => (
            <li key={s.title} className="flex flex-col lg:flex-row lg:items-stretch">
              <Reveal delay={i * 90} className="flex-1">
                <div className="surface flex h-full flex-col gap-3 p-5">
                  <div className="flex items-center justify-between">
                    <span className="grid size-9 place-items-center rounded-lg bg-accent text-primary">
                      <s.icon className="size-4.5" aria-hidden />
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">0{i + 1}</span>
                  </div>
                  <h3 className="text-base font-semibold">{s.title}</h3>
                  <p className="text-sm leading-relaxed text-muted-foreground">{s.text}</p>
                  <p className="mt-auto pt-2 font-mono text-[11px] text-muted-foreground">{s.tag}</p>
                </div>
              </Reveal>
              {i < STEPS.length - 1 && <Connector />}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Connector() {
  return (
    <div aria-hidden className="relative mx-auto h-10 w-px shrink-0 lg:mx-0 lg:h-auto lg:w-8">
      <div className="absolute inset-0 m-auto h-full w-0 border-l border-dashed border-primary/40 lg:h-0 lg:w-full lg:border-t lg:border-l-0" />
      <span className="flow-dot absolute top-0 left-1/2 size-1.5 rounded-full bg-primary lg:top-1/2 lg:left-0" />
    </div>
  );
}
