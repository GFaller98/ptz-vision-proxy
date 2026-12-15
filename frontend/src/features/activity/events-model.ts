import type { ActivityEvent } from '@/api/types';

export type LevelFilter = 'all' | 'problems';

/** Newest first, one copy of each event (a refetch of several pages can overlap). */
export function flattenEvents(pages: ActivityEvent[][] | undefined): ActivityEvent[] {
  const seen = new Set<string>();
  const events: ActivityEvent[] = [];
  for (const page of pages ?? []) {
    for (const event of page) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      events.push(event);
    }
  }
  return events;
}

export function dayKey(iso: string | null): string {
  if (!iso) return 'unknown';
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function dayLabel(iso: string | null, now: number): string {
  if (!iso) return 'Earlier';
  const key = dayKey(iso);
  if (key === dayKey(new Date(now).toISOString())) return 'Today';
  if (key === dayKey(new Date(now - 86_400_000).toISOString())) return 'Yesterday';
  return new Date(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

export interface EventDay {
  key: string;
  /** created_at of the first event of the day, for the heading. */
  at: string | null;
  events: ActivityEvent[];
}

/** Consecutive events of the same local day, in order. */
export function groupByDay(events: ActivityEvent[]): EventDay[] {
  const days: EventDay[] = [];
  for (const event of events) {
    const key = dayKey(event.created_at);
    const last = days.at(-1);
    if (last && last.key === key) last.events.push(event);
    else days.push({ key, at: event.created_at, events: [event] });
  }
  return days;
}
