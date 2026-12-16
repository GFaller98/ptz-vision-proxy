import { useSyncExternalStore } from 'react';

/** One shared timer per interval, however many components show a relative time. */
interface Clock {
  now: number;
  listeners: Set<() => void>;
  timer?: ReturnType<typeof setInterval>;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => number;
}

const clocks = new Map<number, Clock>();

function clock(intervalMs: number): Clock {
  const existing = clocks.get(intervalMs);
  if (existing) return existing;
  const entry: Clock = {
    now: Date.now(),
    listeners: new Set(),
    // Stable functions per interval: useSyncExternalStore resubscribes whenever `subscribe` changes, and a
    // resubscribe that restarted the timer used to change the snapshot on every render (an update loop).
    subscribe(listener) {
      entry.listeners.add(listener);
      if (!entry.timer) {
        entry.timer = setInterval(() => {
          entry.now = Date.now();
          entry.listeners.forEach((l) => l());
        }, intervalMs);
      }
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0 && entry.timer) {
          clearInterval(entry.timer);
          entry.timer = undefined;
        }
      };
    },
    getSnapshot: () => entry.now,
  };
  clocks.set(intervalMs, entry);
  return entry;
}

/** Date.now(), refreshed every `intervalMs`. Use for "8 s ago" labels and countdowns. */
export function useNow(intervalMs = 1000): number {
  const entry = clock(intervalMs);
  return useSyncExternalStore(entry.subscribe, entry.getSnapshot);
}
