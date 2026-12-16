import type { UseQueryResult } from '@tanstack/react-query';
import { Crosshair, Loader2, Target, TriangleAlert } from 'lucide-react';

import { useAlign } from '@/api/mutations/jobs';
import type { Alignment, AlignmentMeasured } from '@/api/types';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ago, fmtPx, fmtSignedPx } from '@/lib/format';
import { isLightingState, lightingInfo } from '@/lib/lighting';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

type Verdict = 'on' | 'off' | 'far';

function verdict(alignment: AlignmentMeasured): Verdict {
  const tolerance = alignment.tolerance_px;
  if (alignment.too_far || (alignment.distance ?? 0) > 3 * tolerance) return 'far';
  return alignment.within_tolerance ? 'on' : 'off';
}

const VERDICT: Record<Verdict, { label: string; dot: string }> = {
  on: { label: 'On target', dot: 'bg-success' },
  off: { label: 'Off target', dot: 'bg-warning' },
  far: { label: 'Too far off', dot: 'bg-danger' },
};

const pill =
  'pointer-events-auto inline-flex h-8 max-w-full items-center gap-2 overflow-hidden rounded-lg whitespace-nowrap bg-black/60 px-2.5 text-xs text-white shadow-lg ring-1 ring-white/10 backdrop-blur-md';

function CorrectButton({ alignment, cameraId }: { alignment: AlignmentMeasured; cameraId: string }) {
  const align = useAlign(alignment.preset_id, cameraId);
  const far = verdict(alignment) === 'far';
  return (
    <button
      type="button"
      onClick={() => align.mutate({ skip_goto: !far })}
      disabled={align.isPending}
      className="-mr-1 inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-white px-2 text-[11px] font-semibold text-black transition-colors outline-none hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-60"
    >
      {align.isPending ? <Loader2 className="size-3 animate-spin" /> : <Crosshair className="size-3" />}
      {far ? 'Send to preset' : 'Correct now'}
    </button>
  );
}

export interface AlignmentReadoutProps {
  cameraId: string;
  query: UseQueryResult<Alignment>;
  /** false: the readout stays hidden (no saved view, a job runs, camera disabled). */
  active: boolean;
}

/** "3.4 px from Gate · 2 min ago" over the picture, with a correction button when off target. */
export function AlignmentReadout({ cameraId, query, active }: AlignmentReadoutProps) {
  const now = useNow(10_000);
  if (!active) return null;
  const { data, error, isFetching, dataUpdatedAt } = query;

  if (!data) {
    if (error) {
      return (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className={pill} tabIndex={0}>
              <TriangleAlert className="size-3.5 text-warning" aria-hidden />
              Could not measure alignment
            </span>
          </TooltipTrigger>
          <TooltipContent>{error.message}</TooltipContent>
        </Tooltip>
      );
    }
    return isFetching ? (
      <span className={pill}>
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        Measuring alignment
      </span>
    ) : null;
  }

  if (data.state === 'not_set_up' || data.state === 'busy') return null;

  if (data.state === 'no_match') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className={pill} tabIndex={0}>
            <Target className="size-3.5 text-white/60" aria-hidden />
            Not at a saved preset
            {isFetching ? <Loader2 className="size-3 animate-spin text-white/60" aria-hidden /> : null}
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">{data.message}</TooltipContent>
      </Tooltip>
    );
  }

  const result = verdict(data);
  const meta = VERDICT[result];
  const state = isLightingState(data.reference_state) ? lightingInfo(data.reference_state) : null;
  return (
    <div
      className={pill}
      role="status"
      aria-label={`${meta.label}: ${fmtPx(data.distance)} from ${data.preset_name}`}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex items-center gap-2 outline-none" tabIndex={0}>
            <span className={cn('size-2 rounded-full', meta.dot)} aria-hidden />
            <span className="tabular font-semibold">{fmtPx(data.distance)}</span>
            <span className="hidden min-w-0 truncate text-white/80 sm:inline">
              from <span className="font-medium text-white">{data.preset_name}</span>
            </span>
            <span className="hidden text-white/50 sm:inline">· {ago(dataUpdatedAt, now)}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">
          <p className="font-medium">
            {meta.label} (tolerance {fmtPx(data.tolerance_px)})
          </p>
          <p className="tabular opacity-80">
            {fmtSignedPx(data.dx)} horizontal · {fmtSignedPx(data.dy)} vertical
          </p>
          {data.reference ? (
            <p className="opacity-80">
              Matched with “{data.reference}”{state ? ` (${state.label})` : ''}
              {data.confidence !== null && data.confidence !== undefined
                ? `, confidence ${data.confidence.toFixed(2)}`
                : ''}
            </p>
          ) : null}
          {!data.last_called ? <p className="opacity-80">Recognised from the picture.</p> : null}
        </TooltipContent>
      </Tooltip>
      {isFetching ? <Loader2 className="size-3 animate-spin text-white/60" aria-label="Measuring" /> : null}
      {result !== 'on' ? <CorrectButton alignment={data} cameraId={cameraId} /> : null}
    </div>
  );
}
