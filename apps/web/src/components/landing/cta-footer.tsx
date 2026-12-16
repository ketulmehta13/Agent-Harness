"use client";
// Final CTA (after MotionSites "VeilGuard CTA": a contained, centered panel with a soft glow) and the
// footer (after "Shipcraft": brand + short line left, link columns right, fine print below).
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Logo } from "@/components/logo";
import { buttonVariants } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { Reveal } from "./reveal";

export function FinalCta() {
  const session = useSession();
  return (
    <section className="py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-5 lg:px-8">
        <Reveal>
          <div className="surface-float relative isolate overflow-hidden px-6 py-14 text-center sm:px-12">
            <div
              aria-hidden
              className="absolute inset-0 -z-10 bg-[radial-gradient(50%_80%_at_50%_100%,color-mix(in_srgb,var(--primary)_16%,transparent),transparent)]"
            />
            <h2 className="mx-auto max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">
              Hand off the task. <span className="text-primary">Keep the control.</span>
            </h2>
            <p className="mx-auto mt-4 max-w-xl text-muted-foreground">
              Create an agent, give it a task, and approve the moments that matter. It keeps going when you don&apos;t.
            </p>
            <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
              <Link href={session ? "/runs" : "/register"} className={buttonVariants({ size: "lg" })}>
                Start a run <ArrowRight />
              </Link>
              {!session && (
                <Link href="/login" className={buttonVariants({ variant: "outline", size: "lg" })}>
                  Sign in
                </Link>
              )}
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

const COLUMNS = [
  { title: "Product", links: [{ href: "#how-it-works", label: "How it works" }, { href: "#features", label: "Features" }, { href: "#preview", label: "Live view" }] },
  { title: "Dashboard", links: [{ href: "/runs", label: "Runs" }, { href: "/agents", label: "Agents" }, { href: "/schedules", label: "Schedules" }] },
];

export function Footer() {
  return (
    <footer className="border-t">
      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-12 sm:grid-cols-[minmax(0,1fr)_auto] lg:px-8">
        <div className="max-w-sm space-y-3">
          <Logo />
          <p className="text-sm text-muted-foreground">Durable, always-on AI agents with their own sandbox and a human in the loop.</p>
        </div>
        <div className="grid grid-cols-2 gap-10">
          {COLUMNS.map((c) => (
            <div key={c.title}>
              <h3 className="text-sm font-medium">{c.title}</h3>
              <ul className="mt-3 space-y-2">
                {c.links.map((l) => (
                  <li key={l.href}>
                    <a href={l.href} className="text-sm text-muted-foreground transition-colors hover:text-foreground">
                      {l.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      <div className="mx-auto max-w-6xl border-t px-5 py-5 text-xs text-muted-foreground lg:px-8">
        Built with Temporal, Next.js and a sandbox per agent.
      </div>
    </footer>
  );
}
