import { useSyncExternalStore } from "react";

const noop = () => () => {};

/** false during SSR and the hydration render, true after. Gate anything that depends on client-only
 *  state (resolved theme, reduced motion) so the first client render matches the server HTML. */
export function useMounted() {
  return useSyncExternalStore(noop, () => true, () => false);
}
