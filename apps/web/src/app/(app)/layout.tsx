"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { AppShell } from "@/components/app/app-shell";
import { useSession } from "@/lib/session";

/** Signed-in area. The API is the real gate (every call needs the JWT); this just routes to /login. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const router = useRouter();
  useEffect(() => {
    if (session === null) {
      // Come back here after signing in (an invite link, a run link).
      const here = window.location.pathname + window.location.search;
      if (here !== "/" && here !== "/runs") window.sessionStorage.setItem("harness.next", here);
      router.replace("/login");
    }
  }, [session, router]);
  if (!session) return <div className="min-h-dvh" />;
  return <AppShell email={session.email}>{children}</AppShell>;
}
