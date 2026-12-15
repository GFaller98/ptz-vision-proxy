import { queryOptions } from '@tanstack/react-query';

import { limiter } from '@/lib/limiter';

import { apiFetch } from '../client';
import { qk } from '../keys';
import type { Alignment } from '../types';

/**
 * How far the camera is from the preset it is at, measured without moving it. Expensive (feature matching on
 * the server), so it goes through limiter.alignment (one per tab), polls every 60 s and stays fresh for 30 s.
 * Callers disable it while a job runs, for disabled cameras, cameras with no saved view, off-screen tiles and
 * while Compare is open for that camera.
 */
export const alignmentQuery = (cameraId: string) =>
  queryOptions({
    queryKey: qk.alignment(cameraId),
    queryFn: ({ signal }) =>
      limiter.alignment.run(
        () => apiFetch<Alignment>(`/api/cameras/${encodeURIComponent(cameraId)}/alignment`, { signal }),
        signal,
      ),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
