import { queryOptions } from '@tanstack/react-query';

import { limiter } from '@/lib/limiter';

import { apiBlob, isRetryable } from '../client';
import { qk } from '../keys';
import type { LightingState, LiveLighting } from '../types';

export interface Snapshot {
  blob: Blob;
  /** When the picture arrived (ms since epoch). */
  at: number;
  /** Lighting the server measured on this frame, when it sends X-Lighting-* headers. */
  lighting?: LiveLighting;
}

const STATES: readonly LightingState[] = ['day', 'night_color', 'night_ir'];

export function parseLighting(headers: Headers): LiveLighting | undefined {
  const state = headers.get('X-Lighting-State') as LightingState | null;
  if (!state || !STATES.includes(state)) return undefined;
  const number = (name: string) => {
    const value = headers.get(name);
    return value === null || value === '' || Number.isNaN(Number(value)) ? null : Number(value);
  };
  return {
    state,
    brightness: number('X-Lighting-Brightness'),
    saturation: number('X-Lighting-Saturation'),
    borderline: headers.get('X-Lighting-Borderline') === 'true',
  };
}

/**
 * One live picture. Goes through limiter.snapshot (3 per tab). structuralSharing is off: a Blob cannot be
 * compared, and every poll is a new picture. Callers pass the poll interval (see snapshotInterval).
 */
export const snapshotQuery = (cameraId: string, width: number) =>
  queryOptions({
    queryKey: qk.snapshot(cameraId, width),
    queryFn: ({ signal }) =>
      limiter.snapshot.run(async (): Promise<Snapshot> => {
        const { blob, headers } = await apiBlob(
          `/api/cameras/${encodeURIComponent(cameraId)}/snapshot?w=${width}`,
          signal,
        );
        return { blob, at: Date.now(), lighting: parseLighting(headers) };
      }, signal),
    structuralSharing: false,
    staleTime: 0,
    retry: (failureCount, error) => isRetryable(error) && failureCount < 2,
  });

export type KeptPictureSource = 'last_live' | 'saved_view';

export interface KeptSnapshot {
  blob: Blob;
  /** When the camera took it (ms since epoch). */
  at: number;
  /** The last live picture the server saw, or the preset's saved view when there was none yet. */
  source: KeptPictureSource;
}

/**
 * The picture the server kept for a camera, shown while the first live one loads. The server answers from
 * memory or disk without contacting the camera, so it skips the snapshot limiter. Fetched once per page; 404
 * (nothing kept yet) is not retried.
 */
export const lastSnapshotQuery = (cameraId: string, width: number) =>
  queryOptions({
    queryKey: qk.lastSnapshot(cameraId, width),
    queryFn: async ({ signal }): Promise<KeptSnapshot> => {
      const { blob, headers } = await apiBlob(
        `/api/cameras/${encodeURIComponent(cameraId)}/snapshot/last?w=${width}`,
        signal,
      );
      const seconds = Number(headers.get('X-Captured-At'));
      return {
        blob,
        at: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : Date.now(),
        source: headers.get('X-Picture-Source') === 'saved_view' ? 'saved_view' : 'last_live',
      };
    },
    structuralSharing: false,
    staleTime: Infinity,
    retry: false,
  });

/** After a failed poll the next one waits longer: min(3 x base, 30 s). */
export function snapshotInterval(baseMs: number | false, failed: boolean): number | false {
  if (baseMs === false) return false;
  return failed ? Math.min(3 * baseMs, 30_000) : baseMs;
}
