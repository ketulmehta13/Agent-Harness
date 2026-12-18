"use client";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, type AuthResult } from "@/lib/api";
import { setSession } from "@/lib/session";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isLogin = mode === "login";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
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
        <Input id="email" type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <div className="relative">
          <Input
            id="password"
            type={show ? "text" : "password"}
            autoComplete={isLogin ? "current-password" : "new-password"}
            placeholder={isLogin ? "Your password" : "At least 8 characters"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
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
      <Button type="submit" className="h-10 w-full" disabled={busy || !email || !password}>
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
