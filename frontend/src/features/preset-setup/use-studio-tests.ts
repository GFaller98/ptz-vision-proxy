import { useIsMutating } from '@tanstack/react-query';
import { toast } from 'sonner';

import { useAlign } from '@/api/mutations/jobs';
import type { CheckResult, Job, LightingState, PresetDetail } from '@/api/types';
import { isRunning, useJob } from '@/components/job/use-job-watcher';
import { fmtPx } from '@/lib/format';

import { useStudio, type TestEntry } from './studio-context';
import { useCheck } from './use-preset-mutations';

/** Outcome words for check results and alignment statuses. */
export function checkVerdict(result: CheckResult): { label: string; tone: 'success' | 'warning' | 'danger' } {
  if (!result.ok) return { label: 'No match', tone: 'danger' };
  if (result.within_tolerance) return { label: 'On target', tone: 'success' };
  if (result.too_far) return { label: 'Too far', tone: 'danger' };
  return { label: 'Off target', tone: 'warning' };
}

const STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'muted' }> = {
  aligned: { label: 'Aligned', tone: 'success' },
  improved: { label: 'Improved', tone: 'success' },
  no_reference: { label: 'No match', tone: 'warning' },
  not_calibrated: { label: 'Not calibrated', tone: 'warning' },
  not_configured: { label: 'Not set up', tone: 'muted' },
  too_far: { label: 'Too far', tone: 'warning' },
  reverted: { label: 'Sent back', tone: 'danger' },
  lost: { label: 'Lost track', tone: 'danger' },
  failed: { label: 'Failed', tone: 'danger' },
  never_run: { label: 'Never run', tone: 'muted' },
};

export function statusInfo(status: string | null | undefined) {
  return STATUS[status ?? 'never_run'] ?? { label: status ?? 'Unknown', tone: 'muted' as const };
}

export function entryFromCheck(result: CheckResult, at = Date.now()): TestEntry {
  const verdict = checkVerdict(result);
  return {
    id: `check-${at}`,
    kind: 'check',
    at,
    ok: result.ok && Boolean(result.within_tolerance),
    distance: result.distance ?? null,
    dx: result.dx ?? null,
    dy: result.dy ?? null,
    confidence: result.confidence ?? null,
    reference: result.reference ?? null,
    referenceState: result.reference_state ?? null,
    liveState: result.lighting?.state ?? null,
    message: result.ok
      ? `${verdict.label}, ${fmtPx(result.distance)} from the saved spot`
      : result.reason || 'No match',
    check: result,
  };
}

interface AlignResult {
  ok?: boolean;
  status?: string;
  message?: string;
  offset_px?: [number, number];
  confidence?: number;
  reference_id?: string | null;
  reference_label?: string | null;
}

export function entryFromJob(job: Job, preset: PresetDetail): TestEntry {
  const result = (job.result ?? {}) as AlignResult;
  const offset = result.offset_px;
  const reference = preset.reference_list.find((r) => r.id === result.reference_id);
  const at = job.finished_at ? new Date(job.finished_at).getTime() : Date.now();
  return {
    id: `align-${job.id}`,
    kind: 'align',
    at,
    ok: job.state === 'done' && Boolean(result.ok),
    // The aligner measures the error on the worse axis; use the same number as its message.
    distance: offset ? Math.max(Math.abs(offset[0]), Math.abs(offset[1])) : null,
    dx: offset?.[0] ?? null,
    dy: offset?.[1] ?? null,
    confidence: result.confidence ?? null,
    reference: result.reference_label ?? null,
    referenceState: (reference?.state ?? null) as LightingState | null,
    liveState: null,
    message: job.state === 'done' ? (result.message ?? job.message) : job.message,
  };
}

/** Go + align and Check without moving, shared by the header's Test menu and the Test tab. */
export function useStudioTests() {
  const studio = useStudio();
  const { preset } = studio;
  const cameraId = preset.camera.id;
  const check = useCheck(preset.id);
  const align = useAlign(preset.id, cameraId);
  const { data: job } = useJob(cameraId, { idlePollMs: 2_500 });
  const checking = useIsMutating({ mutationKey: ['presets', preset.id, 'check'] }) > 0;
  const aligningHere = isRunning(job) && job.kind === 'align' && job.preset_id === preset.id;
  const busy = isRunning(job);

  const runCheck = () => {
    if (!studio.hasMaster) {
      toast.message('Save a view first', {
        description: 'A check compares the live picture with saved samples.',
      });
      return;
    }
    check.mutate(undefined, {
      onSuccess: (result) => {
        studio.addTest(entryFromCheck(result));
        studio.setLiveShift(
          result.ok && result.dx != null && result.dy != null ? [result.dx, result.dy] : null,
        );
        studio.showView('live');
      },
    });
  };

  const runAlign = () => {
    studio.showView('live');
    align.mutate({ skip_goto: false });
  };

  return {
    runCheck,
    runAlign,
    checking,
    aligning: align.isPending || aligningHere,
    busy,
  };
}
