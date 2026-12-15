import { queryOptions } from '@tanstack/react-query';

import { apiFetch } from '../client';
import { qk } from '../keys';
import type { Camera, FrigateConfig } from '../types';

/**
 * Every camera with its presets. The shell keeps this mounted on every page (sidebar), so it is also how the
 * UI notices jobs that Frigate started (camera.job).
 */
export const camerasQuery = () =>
  queryOptions({
    queryKey: qk.cameras.list,
    queryFn: ({ signal }) => apiFetch<Camera[]>('/api/cameras', { signal }),
    refetchInterval: 10_000,
  });

/** One camera (camera and preset pages). Mutations setQueryData it; it is invalidated when a job ends. */
export const cameraQuery = (cameraId: string) =>
  queryOptions({
    queryKey: qk.cameras.detail(cameraId),
    queryFn: ({ signal }) => apiFetch<Camera>(`/api/cameras/${encodeURIComponent(cameraId)}`, { signal }),
    refetchInterval: 15_000,
  });

export const frigateConfigQuery = (cameraId: string) =>
  queryOptions({
    queryKey: qk.frigate(cameraId),
    queryFn: ({ signal }) =>
      apiFetch<FrigateConfig>(`/api/cameras/${encodeURIComponent(cameraId)}/frigate-config`, { signal }),
    staleTime: 60_000,
  });
