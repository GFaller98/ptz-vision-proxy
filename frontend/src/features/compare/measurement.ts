import type { Alignment, AlignmentMeasured, AlignmentNoMatch, CheckResult } from '@/api/types';

/** A check or alignment answer that comes with a picture. */
export type Measurement = CheckResult | AlignmentMeasured | AlignmentNoMatch;

export function asMeasurement(value: Alignment | CheckResult | undefined): Measurement | null {
  if (!value) return null;
  if ('state' in value && value.state !== 'measured' && value.state !== 'no_match') return null;
  return 'capture_url' in value && value.capture_url ? (value as Measurement) : null;
}

/** The check matched this preset and measured an offset. */
export function isMeasured(
  result: Measurement | null,
  presetId: string,
): result is Measurement & { dx: number; dy: number } {
  return Boolean(
    result && result.ok && result.preset_id === presetId && result.dx !== null && result.dy !== null,
  );
}
