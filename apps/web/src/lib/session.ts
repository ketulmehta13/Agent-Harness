// The signed-in session: JWT + email in localStorage. Simple, but readable by any script on the page
// (XSS risk); an httpOnly cookie behind a same-origin proxy would be the hardened version.
import { useSyncExternalStore } from "react";

const KEY = "harness.session";
export type Session = { token: string; email: string };

const listeners = new Set<() => void>();
let cache: { raw: string | null; value: Session | null } = { raw: null, value: null };

function read(): Session | null {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(KEY);
  if (raw !== cache.raw) {
    // Cached by the raw string so useSyncExternalStore gets a stable object between renders.
    let value: Session | null;
    try {
      value = raw ? (JSON.parse(raw) as Session) : null;
    } catch {
      value = null;
    }
    cache = { raw, value };
  }
  return cache.value;
}

export const getToken = () => read()?.token ?? null;

export function setSession(s: Session) {
  window.localStorage.setItem(KEY, JSON.stringify(s));
  listeners.forEach((l) => l());
}

export function clearSession() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(KEY);
  window.localStorage.removeItem("harness.workspace");
  listeners.forEach((l) => l());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  // Other tabs signing in or out.
  const onStorage = (e: StorageEvent) => e.key === KEY && fn();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

/** undefined while not yet read on the client (server render), then the session or null. */
export function useSession(): Session | null | undefined {
  return useSyncExternalStore(subscribe, read, () => undefined);
}
