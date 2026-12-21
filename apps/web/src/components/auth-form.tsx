"use client";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, type AuthResult } from "@/lib/api";
import { setSession } from "@/lib/session";

const noop = () => () => {};

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // false in the server HTML, true once hydrated: a click before that would submit natively (GET, password in the URL).
  const hydrated = useSyncExternalStore(noop, () => true, () => false);
  const isLogin = mode === "login";

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Read the fields from the form itself, not React state: text typed or autofilled (Safari) before
    // hydration never fires onChange, so state-driven values left the button disabled forever.
    const data = new FormData(e.currentTarget);
    const email = String(data.get("email") ?? "").trim();
    const password = String(data.get("password") ?? "");
    if (!email || !password) {
      setError("Enter your email and password.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const r = await api<AuthResult>(`/auth/${mode}`, { method: "POST", body: { email, password }, auth: false });
      setSession({ token: r.token, email: r.user.email });
      // Back to where a signed-out visit started; same-origin paths only (no "//evil.example").
      const next = window.sessionStorage.getItem("harness.next");
      window.sessionStorage.removeItem("harness.next");
      router.replace(next && next.startsWith("/") && !next.startsWith("//") ? next : "/runs");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="w-full space-y-5" noValidate>
      <div className="space-y-1">
        <h2 className="text-2xl font-semibold tracking-tight">{isLogin ? "Welcome back" : "Create your account"}</h2>
        <p className="text-muted-foreground">{isLogin ? "Sign in to watch and steer your agents." : "Start running durable agents in minutes."}</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input id="email" type="email" autoComplete="email" name="email" placeholder="you@example.com" required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <div className="relative">
          <Input
            id="password"
            name="password"
            type={show ? "text" : "password"}
            autoComplete={isLogin ? "current-password" : "new-password"}
            placeholder={isLogin ? "Your password" : "At least 8 characters"}
            className="pr-10"
            required
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? "Hide password" : "Show password"}
            className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
          >
            {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}
      <Button type="submit" className="h-10 w-full" disabled={busy || !hydrated}>
        {busy && <Loader2 className="size-4 animate-spin" />}
        {isLogin ? "Sign in" : "Create account"}
      </Button>
      <p className="text-center text-muted-foreground">
        {isLogin ? "No account yet? " : "Already have an account? "}
        <Link href={isLogin ? "/register" : "/login"} className="font-medium text-primary hover:underline">
          {isLogin ? "Create one" : "Sign in"}
        </Link>
      </p>
    </form>
  );
}
