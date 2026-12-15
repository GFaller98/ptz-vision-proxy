import type { Alignment, Camera, Job } from '@/api/types';

/**
 * One word for a camera's health, used for status dots, filters and summaries. First match wins:
 *
 * - disabled: the camera is switched off in this app
 * - busy: a job (align or calibrate) is running
 * - bad: the Frigate proxy is stopped, the view is too far off (or more than 3x the tolerance), the view
 *   matches no saved preset, or the alignment check failed
 * - warn: off target, not calibrated, or no preset ready
 * - ok: nothing to report
 * - unknown: no signal yet (the camera has no presets at all)
 */
export type Tone = 'disabled' | 'busy' | 'bad' | 'warn' | 'ok' | 'unknown';

/** Pass 'error' when the alignment query failed; undefined when it was not fetched. */
export type AlignmentSignal = Alignment | 'error' | null | undefined;

export function cameraTone(camera: Camera, alignment?: AlignmentSignal, job?: Job | null): Tone {
  if (!camera.enabled) return 'disabled';
  const currentJob = job === undefined ? camera.job : job;
  if (currentJob?.state === 'running') return 'busy';
  if (alignment && alignment !== 'error' && alignment.state === 'busy') return 'busy';
  if (!camera.proxy_running) return 'bad';
  if (alignment === 'error') return 'bad';
  if (alignment?.state === 'no_match') return 'bad';
  if (alignment?.state === 'measured') {
    const tolerance = alignment.tolerance_px;
    if (alignment.too_far || (alignment.distance ?? 0) > 3 * tolerance) return 'bad';
    if (!alignment.within_tolerance) return 'warn';
  }
  if (!camera.calibration) return 'warn';
  if (camera.presets_total > 0 && camera.presets_ready === 0) return 'warn';
  if (camera.presets_total === 0 && !alignment) return 'unknown';
  return 'ok';
}

export interface ToneMeta {
  label: string;
  /** Tailwind classes for a small solid dot. */
  dot: string;
  /** Tailwind classes for a tinted chip. */
  chip: string;
}

export const TONE_META: Record<Tone, ToneMeta> = {
  ok: { label: 'On target', dot: 'bg-success', chip: 'bg-success-bg text-success-ink' },
  warn: { label: 'Needs attention', dot: 'bg-warning', chip: 'bg-warning-bg text-warning-ink' },
  bad: { label: 'Problem', dot: 'bg-danger', chip: 'bg-danger-bg text-danger-ink' },
  busy: { label: 'Moving', dot: 'bg-info animate-pulse', chip: 'bg-info-bg text-info-ink' },
  disabled: { label: 'Disabled', dot: 'bg-muted-foreground/40', chip: 'bg-muted text-muted-foreground' },
  unknown: { label: 'Not set up', dot: 'bg-muted-foreground/60', chip: 'bg-muted text-muted-foreground' },
};

/** Tones that count as "needs attention" in filters and summaries. */
export function needsAttention(tone: Tone): boolean {
  return tone === 'warn' || tone === 'bad';
}
