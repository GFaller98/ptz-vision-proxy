import type { Camera, LightingState, Preset } from '@/api/types';
import { LIGHTING_STATES } from '@/lib/lighting';

import type { ChipTone } from './status-chip';

export const SETUP: Record<Preset['setup'], { label: string; tone: ChipTone; hint: string }> = {
  needs_reference: {
    label: 'No saved view',
    tone: 'warn',
    hint: 'Open the studio and save the exact view once. Until then the preset is not corrected.',
  },
  needs_landmarks: {
    label: 'Add landmarks',
    tone: 'warn',
    hint: 'The saved view has no usable landmarks yet. Add a few in the studio.',
  },
  ready: { label: 'Ready', tone: 'ok', hint: 'Corrected automatically when Frigate calls this preset.' },
};

/** Outcome of the last alignment run, as stored in preset.last_status. */
export const RESULT: Record<string, { label: string; tone: ChipTone }> = {
  aligned: { label: 'Aligned', tone: 'ok' },
  improved: { label: 'Close', tone: 'ok' },
  no_reference: { label: 'No matching view', tone: 'warn' },
  not_calibrated: { label: 'Not calibrated', tone: 'warn' },
  too_far: { label: 'Too far off', tone: 'warn' },
  reverted: { label: 'Sent back to preset', tone: 'bad' },
  lost: { label: 'Lost track', tone: 'bad' },
  failed: { label: 'Failed', tone: 'bad' },
  not_configured: { label: 'Not set up', tone: 'muted' },
};

export function lastResult(preset: Preset): { label: string; tone: ChipTone } | null {
  const status = preset.last_status;
  if (!status || status === 'never_run') return null;
  return RESULT[status] ?? { label: status.replaceAll('_', ' '), tone: 'muted' };
}

/** The last result's own message and source ("frigate" when Frigate called the preset). */
export function lastResultDetails(preset: Preset): { message: string | null; fromFrigate: boolean } {
  const result = preset.last_result as { message?: unknown; source?: unknown };
  return {
    message: typeof result.message === 'string' && result.message ? result.message : null,
    fromFrigate: result.source === 'frigate',
  };
}

/**
 * Lighting states that have a saved view. Uses lighting_states; older servers only send lighting_labels
 * ("Daylight", "Night (lamps)"), which map back by label.
 */
export function coveredStates(preset: Preset): Set<LightingState> {
  if (preset.lighting_states.length > 0) return new Set(preset.lighting_states);
  const byLabel = new Map(LIGHTING_STATES.map((state) => [state.label.toLowerCase(), state.id]));
  const covered = new Set<LightingState>();
  for (const label of preset.lighting_labels) {
    const state = byLabel.get(label.toLowerCase());
    if (state) covered.add(state);
  }
  return covered;
}

export function isSimulated(camera: Camera): boolean {
  return camera.driver === 'simulation' || camera.adapter_type === 'simulation';
}

/**
 * How often the camera page refreshes the live picture: 3 s while a job moves the camera, 5 s when the camera
 * has a snapshot URL (or is simulated), 10 s for RTSP-only cameras (the server keeps the RTSP session warm for
 * 15 s, so 10 s avoids a cold open on every poll).
 */
export function stageInterval(camera: Camera, jobRunning: boolean): number {
  if (jobRunning) return 3_000;
  if (camera.snapshot_url || isSimulated(camera)) return 5_000;
  return 10_000;
}

/** Whether any preset has a saved view, so measuring alignment can give an answer. */
export function hasSavedViews(camera: Camera): boolean {
  return (camera.presets ?? []).some((preset) => preset.references > 0);
}
