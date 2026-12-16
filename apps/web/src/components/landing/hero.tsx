"use client";
// Hero, layout after MotionSites "Anveril": centered eyebrow, two-line headline, sub-copy, two CTAs.
// Restyled to Archly. The Aurora (React Bits, raw WebGL2) is a progressive extra: it mounts only on
// tablet+ widths, without reduced motion, once the browser is idle after load, so it never competes with
// first paint. Underneath, a static CSS gradient is what phones, reduced motion and no-WebGL users see.
import { ArrowDown, ArrowRight } from "lucide-react";
import { useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useTheme } from "next-themes";
import BlurText from "@/components/reactbits/BlurText";
import { buttonVariants } from "@/components/ui/button";
import { useSession } from "@/lib/session";
import { useMounted } from "@/lib/use-mounted";

const Aurora = dynamic(() => import("@/components/reactbits/Aurora"), { ssr: false });

// Archly indigo; dark mode uses deeper stops at lower opacity so the glow stays soft.
const AURORA = {
  light: { stops: ["#4353ff", "#a5adff", "#4353ff"], opacity: 0.5 },
  dark: { stops: ["#2a34a8", "#6f7cff", "#2a34a8"], opacity: 0.32 },
};

const LINE1 = "Agents that keep working";
const LINE2 = "after you close the laptop.";

export function Hero() {
  const session = useSession();
  const mounted = useMounted(); // theme + reduced motion are client-only: decide after hydration
  const prefersReduced = useReducedMotion();
  const reduce = mounted && prefersReduced === true;
  const { resolvedTheme } = useTheme();
  const dark = mounted && resolvedTheme === "dark";
  const a = dark ? AURORA.dark : AURORA.light;
  const showAurora = useIdleAurora() && !reduce;

  // -mt-16 pulls the glow up under the translucent sticky nav (no hard edge); the extra pt adds it back.
  return (
    <section className="relative isolate -mt-16 overflow-hidden">
      <div aria-hidden className="absolute inset-x-0 top-0 -z-10 h-[560px] [mask-image:linear-gradient(to_bottom,black_40%,transparent)]">
        <div className="absolute inset-0 bg-[radial-gradient(60%_70%_at_50%_0%,color-mix(in_srgb,var(--primary)_18%,transparent),transparent)]" />
        {showAurora && (
          <Aurora colorStops={a.stops} opacity={a.opacity} lightMode={!dark} amplitude={0.9} blend={0.6} speed={0.6} mouseInteraction={false} dpr={1} />
        )}
      </div>

      <div className="mx-auto flex max-w-5xl flex-col items-center px-5 pt-36 pb-20 text-center sm:pt-44 lg:pt-48">
        <span className="mb-6 inline-flex items-center gap-2 rounded-full border bg-card/70 px-3 py-1 text-xs text-muted-foreground backdrop-blur">
          <span className="size-1.5 rounded-full bg-success" aria-hidden />
          Durable runs<span className="hidden sm:inline"> on Temporal</span> · sandboxed tools · human approval
        </span>

        {/* One real h1 for screen readers and SEO; the animated lines are decorative copies. */}
        <h1 className="sr-only">
          {LINE1} {LINE2}
        </h1>
        <div aria-hidden className="text-4xl leading-[1.08] font-semibold tracking-tight text-balance sm:text-6xl lg:text-[4.25rem]">
          {reduce ? (
            <>
              <p>{LINE1}</p>
              <p className="text-primary">{LINE2}</p>
            </>
          ) : (
            <>
              <BlurText text={LINE1} trigger="load" delay={70} stepDuration={0.3} className="justify-center" />
              <BlurText text={LINE2} trigger="load" delay={70} stepDuration={0.3} className="justify-center text-primary" />
            </>
          )}
        </div>

        <p className="mt-6 max-w-2xl text-base text-pretty text-muted-foreground sm:text-lg">
          Give an agent a task, a sandbox and a budget. It plans, runs commands, asks before anything risky, and survives
          crashes and restarts. You watch it live, or come back to a finished result.
        </p>

        <div className="mt-9 flex flex-col gap-3 sm:flex-row">
          <Link href={session ? "/runs" : "/register"} className={buttonVariants({ size: "lg", className: "shadow-[var(--shadow-float)]" })}>
            Start a run <ArrowRight />
          </Link>
          <a href="#how-it-works" className={buttonVariants({ variant: "outline", size: "lg" })}>
            Read the docs <ArrowDown />
          </a>
        </div>
      </div>
    </section>
  );
}

/** true once the page has loaded and the main thread is idle, on screens >= 768px only. */
function useIdleAurora() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!window.matchMedia("(min-width: 768px)").matches) return;
    // requestIdleCallback is missing in Safari: fall back to a short timeout.
    const ric = window.requestIdleCallback as typeof window.requestIdleCallback | undefined;
    let cancel = () => {};
    const start = () => {
      if (ric) {
        const id = ric(() => setReady(true), { timeout: 2000 });
        cancel = () => window.cancelIdleCallback(id);
      } else {
        const id = window.setTimeout(() => setReady(true), 600);
        cancel = () => window.clearTimeout(id);
      }
    };
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => {
      window.removeEventListener("load", start);
      cancel();
    };
  }, []);
  return ready;
}
