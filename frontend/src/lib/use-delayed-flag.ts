import { useEffect, useState } from 'react';

/**
 * false until `delayMs` after `enabled` first turns true, then true while enabled. Staggers the first picture
 * fetch of each dashboard tile so they do not all hit the server at once. Once fired for a delay it stays
 * fired: a tile that scrolls out and back in does not wait again.
 */
export function useDelayedFlag(delayMs: number, enabled = true): boolean {
  const [firedFor, setFiredFor] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled || delayMs <= 0) return;
    const timer = setTimeout(() => setFiredFor(delayMs), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs, enabled]);
  return enabled && (delayMs <= 0 || firedFor === delayMs);
}
