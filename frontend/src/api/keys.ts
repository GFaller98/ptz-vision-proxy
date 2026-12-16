/**
 * Query keys. Expensive data (pictures, alignment) lives under its own roots, so
 * invalidateQueries({ queryKey: qk.cameras.all }) never refetches pictures or re-runs feature matching.
 */
export interface EventFilter {
  cameraId?: string;
  level?: 'all' | 'problems';
}

export const qk = {
  session: ['session'] as const,
  health: ['health'] as const,
  settings: ['settings'] as const,
  drivers: ['drivers'] as const,
  catalog: ['catalog'] as const,
  cameras: {
    all: ['cameras'] as const,
    list: ['cameras', 'list'] as const,
    detail: (id: string) => ['cameras', 'detail', id] as const,
  },
  frigate: (id: string) => ['frigate', id] as const,
  simulator: (id: string) => ['simulator', id] as const,
  job: (id: string) => ['job', id] as const,
  /** Every picture size of one camera; use for invalidation. */
  snapshots: (id: string) => ['snapshot', id] as const,
  snapshot: (id: string, w: number) => ['snapshot', id, w] as const,
  /** The server's copy of the last live picture. Its own root: "Refresh picture" never refetches it. */
  lastSnapshot: (id: string, w: number) => ['last-snapshot', id, w] as const,
  alignment: (id: string) => ['alignment', id] as const,
  presetsAll: ['presets'] as const,
  preset: (id: string) => ['presets', id] as const,
  eventsAll: ['events'] as const,
  events: (filter: EventFilter) => ['events', filter] as const,
};
