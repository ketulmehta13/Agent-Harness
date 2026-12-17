export type Readiness = { ok: boolean; checks: Record<string, "ok" | "down"> };

/**
 * Runs every probe in parallel, each with a timeout, so one hung dependency can't hang the endpoint.
 * Reports only "ok"/"down": error text can carry hostnames or credentials in URLs, and this is unauthenticated.
 */
export async function readiness(probes: Record<string, () => Promise<unknown>>, timeoutMs = 3_000): Promise<Readiness> {
  const entries = await Promise.all(
    Object.entries(probes).map(async ([name, probe]) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          probe(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
          }),
        ]);
        return [name, "ok"] as const;
      } catch (err) {
        console.warn(`[api] readiness: ${name} down: ${err instanceof Error ? err.message : String(err)}`);
        return [name, "down"] as const;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  const checks = Object.fromEntries(entries);
  return { ok: entries.every(([, s]) => s === "ok"), checks };
}
