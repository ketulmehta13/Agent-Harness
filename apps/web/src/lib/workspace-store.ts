// The active workspace (feature 16): its id in localStorage, sent as X-Workspace-Id with every API call.
// null = the personal workspace (the API's default). Cleared on sign-out, so the next account on this
// browser doesn't send a workspace it isn't a member of.
import { useSyncExternalStore } from "react";

const KEY = "harness.workspace";
const listeners = new Set<() => void>();

export function getWorkspaceId(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(KEY);
}

export function setWorkspaceId(id: string | null) {
  if (id) window.localStorage.setItem(KEY, id);
  else window.localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => e.key === KEY && fn();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

export function useWorkspaceId(): string | null {
  return useSyncExternalStore(subscribe, getWorkspaceId, () => null);
}
