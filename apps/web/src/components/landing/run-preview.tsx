// Run preview: a static replay of a real demo run (clone -> edit -> commit -> approval -> push), drawn
// with the same visual language as the run page (timeline + terminal). Demo data only; nothing is fetched.
import { Check, Hand, MessageSquare, Terminal } from "lucide-react";
import { Reveal } from "./reveal";

const TIMELINE = [
  { icon: MessageSquare, label: "Plan", detail: "Clone the repo, add a usage section to the README, commit and push." },
  { icon: Terminal, label: "bash", detail: "git clone · ls" },
  { icon: Terminal, label: "write_file", detail: "README.md (+14 lines)" },
  { icon: Terminal, label: "bash", detail: "git commit -m \"docs: add usage\"" },
  { icon: Hand, label: "Approval", detail: "git_push needs your OK", tone: "warn" as const },
  { icon: Check, label: "git_push", detail: "Approved · pushed to main", tone: "ok" as const },
];

const TERMINAL: { t: "cmd" | "out" | "ok"; s: string }[] = [
  { t: "cmd", s: "git clone https://github.com/you/demo-repo && cd demo-repo" },
  { t: "out", s: "Cloning into 'demo-repo'..." },
  { t: "cmd", s: "ls" },
  { t: "out", s: "README.md  app.py  test_app.py" },
  { t: "cmd", s: "git add -A && git commit -m \"docs: add usage\"" },
  { t: "out", s: "[main 3f2c1a9] docs: add usage" },
  { t: "out", s: " 1 file changed, 14 insertions(+)" },
  { t: "ok", s: "Push succeeded: new branch 'main' created on remote." },
];

export function RunPreview() {
  return (
    <section id="preview" className="scroll-mt-20 py-20 sm:py-24">
      <div className="mx-auto max-w-6xl px-5 lg:px-8">
        <Reveal className="mx-auto max-w-2xl text-center">
          <p className="text-sm font-medium text-primary">Live view</p>
          <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Watch every step as it happens</h2>
          <p className="mt-4 text-muted-foreground">A replay of a real demo run. In the dashboard this streams live.</p>
        </Reveal>

        <Reveal className="mt-12">
          <div className="surface-float overflow-hidden">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-5 py-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <span className="size-2 rounded-full bg-success" aria-hidden /> Completed
              </span>
              <span>Steps 7 / 30</span>
              <span>Cost $0.00</span>
              <span className="ml-auto font-mono">demo data</span>
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
              <ol className="space-y-1 border-b p-4 lg:border-r lg:border-b-0">
                {TIMELINE.map((e, i) => (
                  <li key={i} className="flex gap-3 rounded-lg px-2 py-2">
                    <span
                      className={
                        "mt-0.5 grid size-7 shrink-0 place-items-center rounded-md " +
                        (e.tone === "warn" ? "bg-warning/15 text-warning" : e.tone === "ok" ? "bg-success/15 text-success" : "bg-muted text-muted-foreground")
                      }
                    >
                      <e.icon className="size-3.5" aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="block font-mono text-xs font-medium">{e.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">{e.detail}</span>
                    </span>
                  </li>
                ))}
              </ol>

              <div className="min-w-0 bg-muted/40 p-5 font-mono text-[12.5px] leading-6" role="img" aria-label="Terminal output of the demo run">
                {TERMINAL.map((l, i) => (
                  <div key={i} className="truncate">
                    {l.t === "cmd" ? (
                      <>
                        <span className="text-primary">$ </span>
                        <span>{l.s}</span>
                      </>
                    ) : (
                      <span className={l.t === "ok" ? "text-success" : "text-muted-foreground"}>{l.s}</span>
                    )}
                  </div>
                ))}
                <span className="caret mt-1 inline-block h-4 w-2 bg-foreground/70 align-middle" aria-hidden />
              </div>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
