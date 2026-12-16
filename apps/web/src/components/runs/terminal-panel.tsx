"use client";
// Live terminal (xterm.js). Gets the full text so far; writes only what's new, or redraws when the
// text was replaced (e.g. saved output arrived for a command that had been streaming).
import { useEffect, useRef } from "react";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";
import "@xterm/xterm/css/xterm.css";

type Term = { write: (s: string) => void; reset: () => void; dispose: () => void; options: { theme?: object } };

const themes = {
  light: { background: "#ffffff", foreground: "#0f172a", cursor: "#4353ff", selectionBackground: "#eef0ff" },
  dark: { background: "#12151c", foreground: "#e6e8ee", cursor: "#6f7cff", selectionBackground: "#1c2140" },
};

export function TerminalPanel({ text, chatOpen }: { text: string; chatOpen: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Term | null>(null);
  const written = useRef("");
  const latest = useRef(text);
  latest.current = text;
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? themes.dark : themes.light;

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    // xterm touches window/document: load it in the browser only.
    // xterm measures one glyph to size its cell grid: it needs a real font name (it can't read CSS
    // variables) and the font loaded first, or the cells come out wider than the letters.
    void Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), document.fonts.ready]).then(([{ Terminal }, { FitAddon }]) => {
      if (disposed || !host.current) return;
      const mono = getComputedStyle(document.documentElement).getPropertyValue("--font-jetbrains").trim();
      const fontFamily = `${mono ? `${mono}, ` : ""}ui-monospace, Menlo, Consolas, monospace`;
      const t = new Terminal({ convertEol: true, disableStdin: true, fontFamily, fontSize: 12, lineHeight: 1.2, theme, scrollback: 5000 });
      const fit = new FitAddon();
      t.loadAddon(fit);
      t.open(host.current);
      fit.fit();
      term.current = t;
      written.current = "";
      write(latest.current);
      const ro = new ResizeObserver(() => fit.fit());
      ro.observe(host.current);
      cleanup = () => {
        ro.disconnect();
        t.dispose();
      };
    });
    return () => {
      disposed = true;
      cleanup();
      term.current = null;
    };
    // Created once; theme and text are applied by the effects below.
  }, []);

  useEffect(() => {
    if (term.current) term.current.options.theme = theme;
  }, [theme]);

  useEffect(() => write(text), [text]);

  function write(next: string) {
    const t = term.current;
    if (!t) return;
    if (next.startsWith(written.current)) {
      t.write(next.slice(written.current.length));
    } else {
      t.reset();
      t.write(next);
    }
    written.current = next;
  }

  // On desktop the panel is sticky: fill the viewport below the header and tabs, minus the chat bar
  // when it's shown, so the terminal never runs under it or makes the page scroll.
  return (
    <div
      ref={host}
      className={cn("h-[420px] w-full overflow-hidden rounded-md p-1", chatOpen ? "lg:h-[max(300px,calc(100dvh-400px))]" : "lg:h-[max(300px,calc(100dvh-330px))]")}
    />
  );
}
