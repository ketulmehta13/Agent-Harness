"use client";
// Real numbers only (spec: no invented metrics). Sources: `pnpm test` (162 passing), evals/cases.ts
// (5 scenarios, each from a real failure), and the Phase 9 demo run (7 steps, $0 on Groq's free tier).
import CountUp from "@/components/reactbits/CountUp";
import { Reveal } from "./reveal";

const STATS = [
  { to: 162, label: "automated tests", note: "unit, API and workflow" },
  { to: 5, label: "eval scenarios", note: "each from a real failure" },
  { to: 7, label: "steps in the demo run", note: "clone to push, with approval" },
  { to: 0, prefix: "$", label: "demo run cost", note: "on Groq's free tier" },
];

export function Stats() {
  return (
    <section aria-label="Numbers" className="py-16">
      <div className="mx-auto max-w-6xl px-5 lg:px-8">
        <Reveal>
          <dl className="surface grid grid-cols-2 divide-border lg:grid-cols-4 lg:divide-x">
            {STATS.map((s) => (
              <div key={s.label} className="p-6 text-center">
                <dt className="sr-only">{s.label}</dt>
                <dd className="text-4xl font-semibold tracking-tight text-foreground sm:text-5xl">
                  {/* CountUp honours prefers-reduced-motion itself (renders the final value). */}
                  <CountUp to={s.to} prefix={s.prefix ?? ""} duration={1.4} />
                </dd>
                <dd className="mt-2 text-sm font-medium">{s.label}</dd>
                <dd className="text-xs text-muted-foreground">{s.note}</dd>
              </div>
            ))}
          </dl>
        </Reveal>
      </div>
    </section>
  );
}
