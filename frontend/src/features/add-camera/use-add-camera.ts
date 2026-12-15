import { useMutation, useQueryClient } from '@tanstack/react-query';

import { apiFetch } from '@/api/client';
import { qk } from '@/api/keys';
import type {
  Camera,
  CameraCreate,
  CameraCreateResult,
  CameraTest,
  DetectRequest,
  DetectResult,
  TestConnectionResult,
} from '@/api/types';

/** Probes one address. Never retried; the answer is not cached (it may describe a camera on someone's LAN). */
export function useDetectCamera() {
  return useMutation({
    mutationKey: ['cameras', 'detect'],
    mutationFn: ({ body, signal }: { body: DetectRequest; signal: AbortSignal }) =>
      apiFetch<DetectResult>('/api/cameras/detect', { json: body, signal }),
    retry: false,
    gcTime: 0,
    meta: { silent: true },
  });
}

/** Talks to the camera with the form's values. Shown inline, so errors do not toast. */
export function useTestConnection() {
  return useMutation({
    mutationKey: ['cameras', 'test'],
    mutationFn: (body: CameraTest) => apiFetch<TestConnectionResult>('/api/cameras/test', { json: body }),
    gcTime: 0,
    meta: { silent: true },
  });
}

/** Creates the camera. Field errors (409, 422) are mapped onto the form by the dialog. */
export function useCreateCamera() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['cameras', 'create'],
    mutationFn: (body: CameraCreate) => apiFetch<CameraCreateResult>('/api/cameras', { json: body }),
    // The variables hold the camera password: do not keep them in the mutation cache.
    gcTime: 0,
    meta: { silent: true },
    onSuccess: async ({ camera }) => {
      queryClient.setQueryData<Camera>(qk.cameras.detail(camera.id), camera);
      await queryClient.invalidateQueries({ queryKey: qk.cameras.all, refetchType: 'active' });
    },
  });
}
