// One Redis subscriber connection per process, shared by every open stream.
import type { Redis } from "ioredis";
import { redis } from "../db/redis.js";

type Listener = (message: string) => void;

export function createHub() {
  let sub: Redis | undefined;
  const channels = new Map<string, { listeners: Set<Listener>; ready: Promise<unknown> }>();

  function connection() {
    if (!sub) {
      sub = redis.duplicate({ maxRetriesPerRequest: null });
      sub.on("error", (err) => console.error("[redis-sub]", err.message));
      sub.on("message", (channel: string, message: string) => {
        channels.get(channel)?.listeners.forEach((fn) => fn(message));
      });
    }
    return sub;
  }

  return {
    async subscribe(channel: string, listener: Listener) {
      let entry = channels.get(channel);
      if (!entry) {
        entry = { listeners: new Set(), ready: connection().subscribe(channel) };
        channels.set(channel, entry);
      }
      entry.listeners.add(listener);
      await entry.ready;

      const own = entry;
      return () => {
        own.listeners.delete(listener);
        if (!own.listeners.size && channels.get(channel) === own) {
          channels.delete(channel);
          sub?.unsubscribe(channel).catch(() => {});
        }
      };
    },
    close: () => sub?.disconnect(),
  };
}
