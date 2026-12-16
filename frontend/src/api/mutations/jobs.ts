import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ApiError, apiFetch, UnauthorizedError } from '../client';
import { qk } from '../keys';
import type { Camera, Job, LightingState, SimulateResult } from '../types';

/**
 * Show a new job at once: seed ['job', id] and patch camera.job in the list and detail caches, so progress
 * appears before the next poll and the job watcher starts polling fast.
 */
export function seedJob(queryClient: QueryClient, cameraId: string, job: Job): void {
  queryClient.setQueryData(qk.job(cameraId), job);
  const patch = (camera: Camera): Camera => (camera.id === cameraId ? { ...camera, job } : camera);
  queryClient.setQueryData<Camera[]>(qk.cameras.list, (list) => list?.map(patch));
  queryClient.setQueryData<Camera>(qk.cameras.detail(cameraId), (camera) =>
    camera ? patch(camera) : camera,
  );
}

/** 409 means another job already runs: say so and show it, instead of a red error. */
function jobErrorHandler(queryClient: QueryClient, cameraId: string) {
  return (error: Error) => {
    if (error instanceof UnauthorizedError) return; // the query client signs the user out
    if (error instanceof ApiError && error.status === 409) {
      toast.warning(error.message);
      void queryClient.invalidateQueries({ queryKey: qk.job(cameraId) });
      return;
    }
    toast.error(error.message);
  };
}

export interface AlignVariables {
  /** true: correct from where the camera is now, without sending it to the preset first. */
  skip_goto?: boolean;
}

/** Send the camera to the preset (unless skip_goto) and fine-align it. */
export function useAlign(presetId: string, cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'align'],
    mutationFn: ({ skip_goto = false }: AlignVariables = {}) =>
      apiFetch<Job>(`/api/presets/${encodeURIComponent(presetId)}/align`, { json: { skip_goto } }),
    meta: { silent: true },
    onSuccess: (job) => seedJob(queryClient, cameraId, job),
    onError: jobErrorHandler(queryClient, cameraId),
  });
}

/** Measure how the camera moves. preset_id: where to calibrate (null: where it points now). */
export function useCalibrate(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'calibrate'],
    mutationFn: ({ presetId }: { presetId?: string | null } = {}) =>
      apiFetch<Job>(`/api/cameras/${encodeURIComponent(cameraId)}/calibrate`, {
        json: { preset_id: presetId ?? null },
      }),
    meta: { silent: true },
    onSuccess: (job) => seedJob(queryClient, cameraId, job),
    onError: jobErrorHandler(queryClient, cameraId),
  });
}

export function useCancelJob(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'cancel'],
    mutationFn: () =>
      apiFetch<{ cancelled: boolean }>(`/api/cameras/${encodeURIComponent(cameraId)}/cancel`, { json: {} }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: qk.job(cameraId) }),
  });
}

export interface SimulateVariables {
  lighting?: LightingState;
  inverted?: boolean;
}

/** Simulated cameras only: switch the lighting or mount the camera upside down. */
export function useSimulate(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'simulate'],
    mutationFn: (variables: SimulateVariables) =>
      apiFetch<SimulateResult>(`/api/cameras/${encodeURIComponent(cameraId)}/simulate`, { json: variables }),
    // The picture changes at once; fetch it now instead of at the next poll.
    onSuccess: (result) => {
      queryClient.setQueryData(qk.simulator(cameraId), result);
      return queryClient.invalidateQueries({ queryKey: qk.snapshots(cameraId) });
    },
  });
}
