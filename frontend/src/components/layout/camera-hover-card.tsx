import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, ImageOff, Loader2, Plug } from 'lucide-react';
import type { ReactNode } from 'react';

import { errorMessage } from '@/api/client';
import { lastSnapshotQuery } from '@/api/queries/snapshot';
import type { Alignment, Camera, Job } from '@/api/types';
import { JOB_LABEL } from '@/components/job/job-events';
import { useDecodedPicture } from '@/components/snapshot/use-snapshot';
import { StatusDot } from '@/components/status-dot';
import { ago, clockTime, fmtPx } from '@/lib/format';
import { TONE_META, type Tone } from '@/lib/tone';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

const THUMB_WIDTH = 320;

export interface CameraSummaryProps {
  camera: Camera;
  tone: Tone;
  alignment: Alignment | undefined;
  alignmentError: unknown;
  /** When the cached alignment answer arrived (0: never). */
  alignmentAt: number;
  job: Job | null;
}

/** One line about the view: what the last alignment check said, or what is going on instead. */
function viewLine({ camera, alignment, alignmentError, job }: CameraSummaryProps): {
  title: string;
  detail?: string;
} {
  if (!camera.enabled) return { title: 'Turned off', detail: 'Turn it on in Settings to watch it again.' };
  if (job?.state === 'running') return { title: `${JOB_LABEL[job.kind].running} the camera` };
  if (!camera.proxy_running) {
    return { title: 'Proxy for Frigate stopped', detail: `Nothing listens on port ${camera.proxy_port}.` };
  }
  if (alignmentError && !alignment)
    return { title: 'Couldn’t check alignment', detail: errorMessage(alignmentError) };
  if (!alignment) {
    return camera.presets_total === 0
      ? { title: 'No presets yet' }
      : { title: 'Not checked yet', detail: 'The dashboard checks each camera every minute.' };
  }
  switch (alignment.state) {
    case 'measured': {
      const verdict = alignment.within_tolerance
        ? 'On target'
        : alignment.too_far
          ? 'Too far off'
          : 'Off target';
      return {
        title: `${fmtPx(alignment.distance)} · ${verdict}`,
        detail: `“${alignment.preset_name}”, tolerance ${fmtPx(alignment.tolerance_px, 0)}`,
      };
    }
    case 'no_match':
      return { title: 'View doesn’t match a saved view', detail: `Last preset: “${alignment.preset_name}”` };
    case 'not_set_up':
      return { title: 'No saved preset views yet' };
    case 'busy':
      return { title: 'A job is moving the camera' };
  }
}

/**
 * What a camera tile says, in brief, for the sidebar hover card: the picture the server kept, the last
 * alignment answer and the setup state. Reads caches and the kept picture only; it never contacts a camera.
 */
export function CameraSummary(props: CameraSummaryProps) {
  const { camera, tone, alignment, alignmentError, alignmentAt } = props;
  const now = useNow(5_000);
  // The card mounts when it opens: read the kept picture again each time, so it follows the dashboard's polls.
  const kept = useQuery({
    ...lastSnapshotQuery(camera.id, THUMB_WIDTH),
    enabled: camera.enabled,
    refetchOnMount: 'always',
  });
  const { picture } = useDecodedPicture(kept.data);
  const url = picture?.url;
  const line = viewLine(props);
  const failedAgain = Boolean(alignmentError && alignment);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <StatusDot tone={tone} />
        <p className="min-w-0 flex-1 truncate text-sm font-semibold">{camera.name}</p>
        <span
          className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', TONE_META[tone].chip)}
        >
          {TONE_META[tone].label}
        </span>
      </div>

      <div className="relative aspect-video overflow-hidden rounded-md bg-stage">
        {url && kept.data ? (
          <>
            <img src={url} alt={`${camera.name}, last view`} className="size-full object-contain" />
            <span className="tabular absolute right-1.5 bottom-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] leading-none font-medium text-white">
              {kept.data.source === 'saved_view'
                ? 'Saved view'
                : now - kept.data.at < 60_000
                  ? ago(kept.data.at, now)
                  : clockTime(kept.data.at)}
            </span>
          </>
        ) : (
          <div className="flex size-full items-center justify-center text-zinc-500">
            {kept.isFetching ? (
              <Loader2 className="size-4 animate-spin" aria-label="Loading picture" />
            ) : (
              <span className="flex flex-col items-center gap-1 text-[11px]">
                <ImageOff className="size-4" aria-hidden />
                {camera.enabled ? 'No picture yet' : 'Turned off'}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-0.5">
        <p className="text-sm font-medium">{line.title}</p>
        {line.detail ? <p className="line-clamp-2 text-xs text-muted-foreground">{line.detail}</p> : null}
        {failedAgain ? (
          <p className="text-xs text-warning-ink">Last check failed: {errorMessage(alignmentError)}</p>
        ) : null}
        {alignmentAt > 0 && alignment ? (
          <p className="text-[11px] text-muted-foreground">Checked {ago(alignmentAt, now)}</p>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-x-3 gap-y-1 border-t pt-2 text-xs text-muted-foreground">
        <Fact
          ok={Boolean(camera.calibration)}
          icon={
            camera.calibration ? (
              <CheckCircle2 className="size-3.5 text-success" />
            ) : (
              <AlertTriangle className="size-3.5" />
            )
          }
        >
          {camera.calibration ? 'Calibrated' : 'Not calibrated'}
        </Fact>
        <Fact ok={!(camera.presets_total > 0 && camera.presets_ready === 0)}>
          {camera.presets_ready}/{camera.presets_total} presets ready
        </Fact>
        <Fact ok={camera.proxy_running} icon={<Plug className="size-3.5" />}>
          Port {camera.proxy_port}
          {camera.proxy_running ? '' : ' · stopped'}
        </Fact>
        <span className="w-full truncate">{camera.driver_label}</span>
      </div>
    </div>
  );
}

function Fact({ ok, icon, children }: { ok: boolean; icon?: ReactNode; children: ReactNode }) {
  return (
    <span
      className={cn(
        'tabular inline-flex items-center gap-1 whitespace-nowrap',
        !ok && 'font-medium text-warning-ink',
      )}
    >
      {icon ? <span aria-hidden>{icon}</span> : null}
      {children}
    </span>
  );
}
