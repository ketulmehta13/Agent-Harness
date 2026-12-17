import { Redis } from "ioredis";

export type Unsubscribe = () => Promise<void>;

/** Live RunEvents for the SSE stream. One Redis subscriber connection serves every open stream. */
export interface EventBus {
  subscribe(channel: string, onMessage: (data: string) => void): Promise<Unsubscribe>;
}

export function redisEventBus(url: string): EventBus & { close(): Promise<void>; ping(): Promise<unknown> } {
  // A connection in subscriber mode can't run other commands, so it gets its own.
  const sub = new Redis(url);
  const listeners = new Map<string, Set<(data: string) => void>>();
  sub.on("message", (channel: string, data: string) => {
    for (const fn of listeners.get(channel) ?? []) fn(data);
  });

  return {
    async subscribe(channel, onMessage) {
      let set = listeners.get(channel);
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
        await sub.subscribe(channel);
      }
      set.add(onMessage);
      return async () => {
        set.delete(onMessage);
        if (set.size === 0 && listeners.get(channel) === set) {
          listeners.delete(channel);
          await sub.unsubscribe(channel);
        }
      };
    },
    async close() {
      sub.disconnect();
    },
    // PING is one of the few commands allowed on a connection in subscriber mode.
    ping: () => sub.ping(),
  };
}
