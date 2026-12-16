"use client";
// Fade-up on scroll. Replaces React Bits FadeContent, which needs gsap (not in the stack): one shared
// IntersectionObserver + a CSS transition (.reveal in globals.css). Reduced motion: the global rule
// shortens transitions to ~0ms, so content simply appears.
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

let observer: IntersectionObserver | null = null;
function getObserver() {
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.setAttribute("data-shown", "");
        observer?.unobserve(e.target); // reveal once
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  return observer;
}

export function Reveal({ children, className, delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = getObserver();
    io.observe(el);
    return () => io.unobserve(el);
  }, []);
  return (
    <div ref={ref} className={cn("reveal", className)} style={delay ? { transitionDelay: `${delay}ms` } : undefined}>
      {children}
    </div>
  );
}
