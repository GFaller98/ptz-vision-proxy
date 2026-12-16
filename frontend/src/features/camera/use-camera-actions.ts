import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ApiError, apiFetch, UnauthorizedError } from '@/api/client';
import { qk } from '@/api/keys';
import type { Camera, DiscoverResult, NudgeResult } from '@/api/types';

const base = (cameraId: string) => `/api/cameras/${encodeURIComponent(cameraId)}`;

/** Store a fresh camera in the detail cache and in the list, so every screen shows it at once. */
export function storeCamera(queryClient: QueryClient, camera: Camera): void {
  queryClient.setQueryData(qk.cameras.detail(camera.id), camera);
  queryClient.setQueryData<Camera[]>(qk.cameras.list, (list) =>
    list?.map((item) => (item.id === camera.id ? camera : item)),
  );
}

/** Reload the presets from the camera (native presets) or check the connection (virtual presets). */
export function useDiscover(camera: Camera) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', camera.id, 'discover'],
    mutationFn: () => apiFetch<DiscoverResult>(`${base(camera.id)}/discover`, { json: {} }),
    onSuccess: (result) => {
      storeCamera(queryClient, result.camera);
      result.warnings.forEach((warning) => toast.warning(warning));
      if (result.camera.presets_mode === 'virtual') toast.success('The camera answered');
      else toast.success(`Presets reloaded: ${result.camera.presets_total} on the camera`);
    },
  });
}

/** Set the tolerance to the value calibration recommends. */
export function useApplyRecommendedTolerance(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'apply-recommended-tolerance'],
    mutationFn: () => apiFetch<Camera>(`${base(cameraId)}/apply-recommended-tolerance`, { json: {} }),
    onSuccess: (camera) => {
      storeCamera(queryClient, camera);
      toast.success(`Tolerance set to ${camera.settings.tolerance_px} px`);
    },
  });
}

export type NudgeDirection = 'left' | 'right' | 'up' | 'down';

/** A 409 means the camera is busy (a job runs): a warning, not an error. */
function warnOn409(error: Error) {
  if (error instanceof UnauthorizedError) return;
  if (error instanceof ApiError && error.status === 409) toast.warning(error.message);
  else toast.error(error.message);
}

/**
 * Move the view by about `px` pixels. Fetches a new picture shortly after, once the motor stopped. Used by the
 * camera page and the preset studio.
 */
export function useNudge(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'nudge'],
    mutationFn: ({ direction, px }: { direction: NudgeDirection; px: number }) =>
      apiFetch<NudgeResult>(`${base(cameraId)}/nudge`, { json: { direction, px } }),
    meta: { silent: true },
    onError: warnOn409,
    onSuccess: () => {
      window.setTimeout(() => void queryClient.invalidateQueries({ queryKey: qk.snapshots(cameraId) }), 600);
    },
  });
}

/** Send the camera to a preset without fine-aligning it. Used by the camera page and the preset studio. */
export function useGotoPreset(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'goto'],
    mutationFn: (presetId: string) =>
      apiFetch<{ ok: boolean }>(`/api/presets/${encodeURIComponent(presetId)}/goto`, { json: {} }),
    meta: { silent: true },
    onError: warnOn409,
    onSuccess: () => {
      // Presets take a few seconds to reach; refresh the picture twice.
      for (const delay of [1_500, 4_000]) {
        window.setTimeout(
          () => void queryClient.invalidateQueries({ queryKey: qk.snapshots(cameraId) }),
          delay,
        );
      }
    },
  });
}

/** Switch the camera on or off in this app (off stops its Frigate proxy). */
export function useSetEnabled(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'enabled'],
    mutationFn: (enabled: boolean) =>
      apiFetch<{ camera: Camera; warnings: string[] }>(base(cameraId), {
        method: 'PATCH',
        json: { enabled },
      }),
    onSuccess: (result) => {
      storeCamera(queryClient, result.camera);
      result.warnings.forEach((warning) => toast.warning(warning));
    },
  });
}

/** Delete the camera. The caller navigates away first, then calls forgetCamera. */
export function useDeleteCamera(cameraId: string) {
  return useMutation({
    mutationKey: ['cameras', cameraId, 'delete'],
    mutationFn: () => apiFetch<void>(base(cameraId), { method: 'DELETE' }),
  });
}

/** Drop everything cached about a deleted camera. */
export function forgetCamera(queryClient: QueryClient, cameraId: string): void {
  queryClient.setQueryData<Camera[]>(qk.cameras.list, (list) => list?.filter((c) => c.id !== cameraId));
  for (const key of [
    qk.cameras.detail(cameraId),
    qk.snapshots(cameraId),
    qk.alignment(cameraId),
    qk.job(cameraId),
  ]) {
    queryClient.removeQueries({ queryKey: key });
  }
  void queryClient.invalidateQueries({ queryKey: qk.cameras.all });
  void queryClient.invalidateQueries({ queryKey: qk.eventsAll });
}
