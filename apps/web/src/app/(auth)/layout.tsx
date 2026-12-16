// Auth layout adapted from MotionSites "Cutora" (log-in page): brand top-left, pitch on the left,
// form card on the right. Restyled to Archly: dot grid instead of the photo, --primary instead of
// amber, Inter, surface card. The card keeps its natural height and the two columns sit centered in
// a max-width container, so wide and short screens both look balanced (no stretched empty card).
import { Eye, ShieldCheck, Timer } from "lucide-react";
import Link from "next/link";
import { Logo } from "@/components/logo";
import { ThemeToggle } from "@/components/theme-toggle";

const FEATURES = [
  { icon: Timer, title: "Durable runs", text: "Every step is checkpointed on Temporal. Crashes resume where they stopped." },
  { icon: ShieldCheck, title: "Sandboxed and approved", text: "Commands run in an isolated sandbox. Risky actions wait for your OK." },
  { icon: Eye, title: "Live view", text: "Watch thoughts, tool calls and terminal output as they happen." },
];

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-5 lg:px-10">
        <Link href="/" aria-label="Agent Harness home" className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          <Logo />
        </Link>
        <ThemeToggle />
      </header>
      <main className="mx-auto grid w-full max-w-6xl flex-1 content-center items-center gap-10 px-6 pb-10 lg:grid-cols-[minmax(0,1fr)_440px] lg:gap-16 lg:px-10">
        {/* On phones the form comes first; the pitch follows. */}
        <div className="surface order-first w-full max-w-md justify-self-center p-6 animate-in-up sm:p-8 lg:order-last lg:max-w-none">{children}</div>
        <section className="max-w-xl space-y-8 animate-in-up">
          <div>
            <h1 className="text-3xl leading-tight font-semibold tracking-tight lg:text-4xl">
              Agents that keep working. <span className="text-primary">You stay in control.</span>
            </h1>
            <p className="mt-3 text-[15px] text-muted-foreground">An always-on agent harness with a dashboard for everything it does.</p>
          </div>
          <ul className="grid gap-4">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-3">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-primary">
                  <Icon className="size-4" />
                </span>
                <div>
                  <p className="font-medium">{title}</p>
                  <p className="text-sm text-muted-foreground">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
