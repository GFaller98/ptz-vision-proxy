import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { ApiError, apiFetch } from '@/api/client';
import { qk } from '@/api/keys';
import type {
  Capture,
  CheckResult,
  Landmark,
  LandmarkPatch,
  PresetDetail,
  PresetPatch,
  ReferencePatch,
  ReferenceSave,
} from '@/api/types';

/**
 * Every write the preset studio makes. Preset, sample and landmark writes answer with the whole preset, which
 * goes straight into the ['presets', id] cache. Sample writes also refresh the camera caches (coverage icons and
 * "presets ready" on the camera page and dashboard).
 */

const presetPath = (presetId: string) => `/api/presets/${encodeURIComponent(presetId)}`;

export interface LandmarkClickResult {
  landmark: Landmark;
  preset: PresetDetail;
}

export interface SuggestResult {
  added: number;
  preset: PresetDetail;
}

function store(queryClient: QueryClient, preset: PresetDetail) {
  queryClient.setQueryData(qk.preset(preset.id), preset);
}

function storeAndRefreshCameras(queryClient: QueryClient, preset: PresetDetail) {
  store(queryClient, preset);
  void queryClient.invalidateQueries({ queryKey: qk.cameras.all });
}

export function usePatchPreset(presetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'patch'],
    mutationFn: (patch: PresetPatch) =>
      apiFetch<PresetDetail>(presetPath(presetId), { method: 'PATCH', json: patch }),
    onSuccess: (preset) => storeAndRefreshCameras(queryClient, preset),
  });
}

/** Dead zones: the whole cell list, sent after the brush stops. Silent; the caller rolls back and toasts. */
export function usePatchIgnoreCells(presetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'ignore-cells'],
    mutationFn: (cells: number[]) =>
      apiFetch<PresetDetail>(presetPath(presetId), { method: 'PATCH', json: { ignore_cells: cells } }),
    meta: { silent: true },
    onSuccess: (preset) => store(queryClient, preset),
  });
}

export function useAddLandmark(presetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'landmarks', 'add'],
    mutationFn: (point: { x: number; y: number }) =>
      apiFetch<LandmarkClickResult>(`${presetPath(presetId)}/landmarks`, { json: point }),
    onSuccess: (result) => store(queryClient, result.preset),
  });
}

export function useSuggestLandmarks(presetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'landmarks', 'suggest'],
    mutationFn: () => apiFetch<SuggestResult>(`${presetPath(presetId)}/landmarks/suggest`, { json: {} }),
    onSuccess: (result) => store(queryClient, result.preset),
  });
}

export interface PatchLandmarkVariables extends LandmarkPatch {
  id: string;
}

/** Rename, enable, or move and resize (x, y, w, h in main-sample space; the server grades the box again). */
export function usePatchLandmark(presetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'landmarks', 'patch'],
    mutationFn: ({ id, ...patch }: PatchLandmarkVariables) =>
      apiFetch<PresetDetail>(`/api/landmarks/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch }),
    onSuccess: (preset) => store(queryClient, preset),
  });
}

export function useDeleteLandmark(presetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'landmarks', 'delete'],
    mutationFn: (id: string) =>
      apiFetch<PresetDetail>(`/api/landmarks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: (preset) => store(queryClient, preset),
  });
}

/** Take the picture to save (two frames a moment apart) and estimate where the main view is in it. */
export function useCapture(presetId: string) {
  return useMutation({
    mutationKey: ['presets', presetId, 'capture'],
    mutationFn: () => apiFetch<Capture>(`${presetPath(presetId)}/capture`, { json: {} }),
  });
}

export function useSaveReference(presetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'references', 'save'],
    mutationFn: (body: ReferenceSave) =>
      apiFetch<PresetDetail>(`${presetPath(presetId)}/references`, { json: body }),
    // The caller decides: an expired picture or a full slot gets its own message.
    meta: { silent: true },
    onSuccess: (preset) => storeAndRefreshCameras(queryClient, preset),
  });
}

export interface PatchReferenceVariables extends ReferencePatch {
  id: string;
}

/** Rename, approve (status "active"), move to another lighting state, or make it the main sample. */
export function usePatchReference(presetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'references', 'patch'],
    mutationFn: ({ id, ...patch }: PatchReferenceVariables) =>
      apiFetch<PresetDetail>(`/api/references/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch }),
    onSuccess: (preset) => storeAndRefreshCameras(queryClient, preset),
  });
}

export function useDeleteReference(presetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['presets', presetId, 'references', 'delete'],
    mutationFn: (id: string) =>
      apiFetch<PresetDetail>(`/api/references/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: (preset) => storeAndRefreshCameras(queryClient, preset),
  });
}

/** Measure the live view against the saved samples without moving the camera. */
export function useCheck(presetId: string) {
  return useMutation({
    mutationKey: ['presets', presetId, 'check'],
    mutationFn: () => apiFetch<CheckResult>(`${presetPath(presetId)}/check`, { json: {} }),
  });
}

/** True when the error says the captured picture is gone (server restarted or 10 minutes passed). */
export function isExpiredCapture(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export function isFullSlot(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}
