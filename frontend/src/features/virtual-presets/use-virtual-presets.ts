import { useMutation, useQueryClient } from '@tanstack/react-query';

import { apiFetch } from '@/api/client';
import { qk } from '@/api/keys';
import type { Camera, PresetDetail } from '@/api/types';

/**
 * Virtual presets: cameras that keep no presets themselves (the E27 bulb, the simulator) save "where the camera
 * points now" as a preset in this app. Native presets are managed in the camera's own app.
 */

function patchPresetName(camera: Camera | undefined, presetId: string, name: string): Camera | undefined {
  if (!camera?.presets) return camera;
  return { ...camera, presets: camera.presets.map((p) => (p.id === presetId ? { ...p, name } : p)) };
}

/** Save where the camera points now as a new preset. Errors (409 duplicate name) are shown by the caller. */
export function useCreateVirtualPreset(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'presets', 'create'],
    mutationFn: (name: string) =>
      apiFetch<PresetDetail>(`/api/cameras/${encodeURIComponent(cameraId)}/presets`, { json: { name } }),
    meta: { silent: true },
    onSuccess: (preset) => {
      queryClient.setQueryData(qk.preset(preset.id), preset);
      void queryClient.invalidateQueries({ queryKey: qk.cameras.all });
      void queryClient.invalidateQueries({ queryKey: qk.eventsAll });
    },
  });
}

/** Rename a virtual preset (Frigate lists it by this name). */
export function useRenamePreset(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'presets', 'rename'],
    mutationFn: ({ presetId, name }: { presetId: string; name: string }) =>
      apiFetch<PresetDetail>(`/api/presets/${encodeURIComponent(presetId)}`, {
        method: 'PATCH',
        json: { name },
      }),
    meta: { silent: true },
    onSuccess: (preset) => {
      queryClient.setQueryData(qk.preset(preset.id), preset);
      queryClient.setQueryData<Camera>(qk.cameras.detail(cameraId), (camera) =>
        patchPresetName(camera, preset.id, preset.name),
      );
      queryClient.setQueryData<Camera[]>(qk.cameras.list, (list) =>
        list?.map((camera) =>
          camera.id === cameraId ? (patchPresetName(camera, preset.id, preset.name) ?? camera) : camera,
        ),
      );
      void queryClient.invalidateQueries({ queryKey: qk.cameras.all });
    },
  });
}

/** Delete a virtual preset and its saved views. The server answers with the updated camera. */
export function useDeletePreset(cameraId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', cameraId, 'presets', 'delete'],
    mutationFn: (presetId: string) =>
      apiFetch<Camera>(`/api/presets/${encodeURIComponent(presetId)}`, { method: 'DELETE' }),
    onSuccess: (camera, presetId) => {
      queryClient.setQueryData(qk.cameras.detail(cameraId), camera);
      queryClient.setQueryData<Camera[]>(qk.cameras.list, (list) =>
        list?.map((item) => (item.id === cameraId ? camera : item)),
      );
      queryClient.removeQueries({ queryKey: qk.preset(presetId) });
      void queryClient.invalidateQueries({ queryKey: qk.alignment(cameraId) });
      void queryClient.invalidateQueries({ queryKey: qk.eventsAll });
    },
  });
}
