import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { snapshotInterval, snapshotQuery } from '@/api/queries/snapshot';
import type { LightingState, LiveLighting } from '@/api/types';

/** The studio's live picture size. The canvas and this hook share one query (and one request per poll). */
export const STUDIO_PICTURE_WIDTH = 1280;

/**
 * Lighting of the live picture, from the X-Lighting-* headers of the studio's snapshot polls. `nowState` only
 * changes after two polls in a row agree, so dusk does not make the "Now" pill flicker.
 */
export function useLiveLighting(cameraId: string, intervalMs: number | false, enabled = true) {
  const { data } = useQuery({
    ...snapshotQuery(cameraId, STUDIO_PICTURE_WIDTH),
    enabled,
    // Same backoff as the picture itself, so a failing camera is polled more slowly by both observers.
    refetchInterval: (query) => snapshotInterval(intervalMs, query.state.status === 'error'),
    refetchIntervalInBackground: false,
    select: (snapshot) => ({ at: snapshot.at, lighting: snapshot.lighting ?? null }),
  });
  const [stable, setStable] = useState<{
    at: number | undefined;
    state: LightingState | null;
    candidate: LightingState | null;
  }>({ at: undefined, state: null, candidate: null });

  // Adjust during render when a new poll arrives (no effect, no extra commit).
  const state = data?.lighting?.state ?? null;
  const at = data?.at;
  if (at !== undefined && at !== stable.at) {
    if (state === null) setStable({ at, state: null, candidate: null });
    else if (state === stable.candidate) setStable({ at, state, candidate: state });
    else setStable({ at, state: stable.state, candidate: state });
  }

  return { nowState: stable.state, lighting: (data?.lighting ?? null) as LiveLighting | null };
}
