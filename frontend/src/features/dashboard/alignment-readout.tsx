import { Link } from '@tanstack/react-router';
import {
  AlertCircle,
  Crosshair,
  Layers,
  Lightbulb,
  Loader2,
  RotateCw,
  Send,
  Settings,
  Wrench,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { toast } from 'sonner';

import { errorMessage } from '@/api/client';
import { useAlign } from '@/api/mutations/jobs';
import type { Alignment, AlignmentMeasured, AlignmentNoMatch, Camera, Job } from '@/api/types';
import { JOB_LABEL } from '@/components/job/job-events';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ago, dateTime, fmtPx, fmtSignedPx } from '@/lib/format';
import { lightingInfo } from '@/lib/lighting';
import { TONE_META, type Tone } from '@/lib/tone';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

import { hasSavedViews, verdictOf, type Verdict } from './camera-status';

const VERDICT: Record<Verdict, { label: string; tone: Tone }> = {
  on_target: { label: 'On target', tone: 'ok' },
  off_target: { label: 'Off target', tone: 'warn' },
  too_far: { label: 'Too far off', tone: 'bad' },
};

function measuredTone(result: AlignmentMeasured): Tone {
  const verdict = verdictOf(result);
  if (verdict === 'off_target' && (result.distance ?? 0) > 3 * result.tolerance_px) return 'bad';
  return VERDICT[verdict].tone;
}

export interface AlignmentReadoutProps {
  camera: Camera;
  /** The alignment answer; undefined while none arrived yet. */
  alignment: Alignment | undefined;
  error: unknown;
  /** A check is in flight (the previous answer stays on screen). */
  fetching: boolean;
  /** A job runs on this camera (its progress shows over the picture). */
  job: Job | null;
  onCompare: (presetId: string) => void;
  onCheckAgain: () => void;
}

/**
 * "How far off is it" for one camera: the measured distance with a gauge and the next useful action, or why
 * there is no measurement. The previous answer stays while a new check runs.
 */
export function AlignmentReadout({
  camera,
  alignment,
  error,
  fetching,
  job,
  onCompare,
  onCheckAgain,
}: AlignmentReadoutProps) {
  const running = job?.state === 'running' || alignment?.state === 'busy';
  let body: ReactNode;

  if (!camera.enabled) {
    body = (
      <>
        <Message
          title="Not watched"
          detail="This camera is turned off. Turn it on to see its picture again."
        />
        <Actions>
          <Button asChild size="sm" variant="outline">
            <Link to="/cameras/$cameraId/settings" params={{ cameraId: camera.id }}>
              <Settings />
              Settings
            </Link>
          </Button>
        </Actions>
      </>
    );
  } else if (running) {
    body = (
      <Message
        icon={<Loader2 className="size-4 animate-spin text-info" aria-hidden />}
        title={job ? `${JOB_LABEL[job.kind].running} the camera` : 'Moving the camera'}
        detail="Progress shows on the picture. The view is checked again when it ends."
      />
    );
  } else if (!hasSavedViews(camera) || alignment?.state === 'not_set_up') {
    body = (
      <>
        <Message
          title={camera.presets_total === 0 ? 'No presets yet' : 'No saved preset views yet'}
          detail="Save the exact view of a preset to see how far off the camera is."
        />
        <Actions>
          <Button asChild size="sm" variant="outline">
            <Link to="/cameras/$cameraId" params={{ cameraId: camera.id }}>
              <Wrench />
              Set up presets
            </Link>
          </Button>
        </Actions>
      </>
    );
  } else if (error && !fetching && !alignment) {
    body = (
      <>
        <Message
          icon={<AlertCircle className="size-4 text-danger" aria-hidden />}
          title="Couldn’t check alignment"
          detail={errorMessage(error)}
        />
        <Actions>
          <Button size="sm" variant="outline" onClick={onCheckAgain}>
            <RotateCw />
            Try again
          </Button>
        </Actions>
      </>
    );
  } else if (!alignment) {
    body = <ReadoutSkeleton />;
  } else if (alignment.state === 'measured') {
    body = <Measured camera={camera} result={alignment} onCompare={onCompare} />;
  } else if (alignment.state === 'no_match') {
    body = <NoMatch camera={camera} result={alignment} onCompare={onCompare} />;
  }

  // Stale while revalidate: the previous answer stays, dimmed, while a new check runs or after one failed.
  const failedAgain = Boolean(error && alignment && !fetching && !running);
  const refreshing = fetching && Boolean(alignment) && !running;

  return (
    <div
      className="relative flex min-h-[8.5rem] flex-1 flex-col gap-2"

      aria-busy={fetching}
    >
      {failedAgain ? (
        <p
          role="status"
          className="flex items-center gap-1.5 rounded-md bg-warning-bg px-2 py-1 text-xs text-warning-ink"
        >
          <AlertCircle className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate" title={errorMessage(error)}>
            Last check failed. This is the previous result.
          </span>
          <button
            type="button"
            onClick={onCheckAgain}
            className="shrink-0 font-medium underline-offset-2 hover:underline"
          >
            Try again
          </button>
        </p>
      ) : null}
      <div
        className={cn(
          'flex flex-1 flex-col gap-2 transition-opacity duration-300',
          (refreshing || failedAgain) && 'opacity-60',
        )}
      >
        {body}
      </div>
    </div>
  );
}

/** An answer older than this (tile off screen, tab hidden, checks failing) is called out in amber. */
export const ALIGNMENT_STALE_MS = 150_000;

/**
 * How current the alignment answer is, for the tile header: "Checking…" while a check runs, else "12 s ago",
 * in amber once it is older than ALIGNMENT_STALE_MS. Nothing before the first answer (the skeleton shows).
 */
export function AlignmentFreshness({ updatedAt, fetching }: { updatedAt: number; fetching: boolean }) {
  const now = useNow(5_000);
  if (fetching) {
    return (
      <span
        role="status"
        className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
      >
        <Loader2 className="size-3 animate-spin" aria-hidden />
        Checking…
      </span>
    );
  }
  if (!updatedAt) return null;
  const stale = now - updatedAt > ALIGNMENT_STALE_MS;
  return (
    <span
      title={`Alignment checked ${dateTime(updatedAt)}`}
      data-stale={stale || undefined}
      className={cn(
        'tabular shrink-0 text-[11px]',
        stale ? 'font-medium text-warning-ink' : 'text-muted-foreground',
      )}
    >
      {stale ? `Checked ${ago(updatedAt, now)}` : ago(updatedAt, now)}
    </span>
  );
}

function Message({ icon, title, detail }: { icon?: ReactNode; title: string; detail?: string }) {
  return (
    <div className="flex items-start gap-2">
      {icon ? <span className="mt-0.5">{icon}</span> : null}
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        {detail ? <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{detail}</p> : null}
      </div>
    </div>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">{children}</div>;
}

function ReadoutSkeleton() {
  return (
    <div className="flex flex-col gap-2" role="status" aria-label="Checking alignment">
      <Skeleton className="h-7 w-28" />
      <Skeleton className="h-3 w-40" />
      <Skeleton className="h-1.5 w-full" />
      <Skeleton className="h-3 w-48" />
    </div>
  );
}

/** Distance bar. Full width is 4x the tolerance; the tick marks the tolerance. */
export function AlignmentGauge({
  distance,
  tolerance,
  tone,
}: {
  distance: number;
  tolerance: number;
  tone: Tone;
}) {
  const fill = Math.min(100, (distance / Math.max(tolerance * 4, 0.1)) * 100);
  return (
    <div
      className="relative h-1.5 w-full rounded-full bg-muted"
      role="meter"
      aria-label="Distance from the saved view"
      aria-valuemin={0}
      aria-valuemax={tolerance * 4}
      aria-valuenow={Math.min(distance, tolerance * 4)}
      title="Distance from the saved view. The mark is the tolerance."
    >
      <div
        className={cn('h-full rounded-full transition-[width] duration-500', TONE_META[tone].dot)}
        style={{ width: `${Math.max(fill, 2)}%` }}
      />
      <span className="absolute -top-0.5 left-1/4 h-2.5 w-px bg-foreground/50" aria-hidden />
    </div>
  );
}

function Measured({
  camera,
  result,
  onCompare,
}: {
  camera: Camera;
  result: AlignmentMeasured;
  onCompare: (presetId: string) => void;
}) {
  const verdict = verdictOf(result);
  const tone = measuredTone(result);
  const borrowed =
    result.reference_state && result.lighting?.state && result.reference_state !== result.lighting.state
      ? { matched: lightingInfo(result.reference_state), live: lightingInfo(result.lighting.state) }
      : null;

  return (
    <>
      <div className="flex items-center gap-2">
        <span className="tabular text-2xl leading-none font-semibold tracking-tight">
          {(result.distance ?? 0).toFixed(1)}
          <span className="ml-0.5 text-sm font-normal text-muted-foreground">px</span>
        </span>
        <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', TONE_META[tone].chip)}>
          {VERDICT[verdict].label}
        </span>
      </div>
      <p className="truncate text-xs text-muted-foreground">
        “{result.preset_name}”{result.last_called ? '' : ' (recognised)'} · tolerance{' '}
        {fmtPx(result.tolerance_px, 0)}
      </p>
      <AlignmentGauge distance={result.distance ?? 0} tolerance={result.tolerance_px} tone={tone} />
      <p className="tabular text-xs text-muted-foreground">
        {fmtSignedPx(result.dx)} horizontal · {fmtSignedPx(result.dy)} vertical
      </p>
      {borrowed ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Lightbulb className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
          <span>
            Matched with a {borrowed.matched.label} view.{' '}
            <Link
              to="/presets/$presetId"
              params={{ presetId: result.preset_id }}
              search={{ slot: borrowed.live.id }}
              className="font-medium text-foreground underline-offset-2 hover:underline"
            >
              Add a {borrowed.live.label} view
            </Link>{' '}
            for better accuracy.
          </span>
        </p>
      ) : null}
      <Actions>
        {verdict === 'off_target' ? (
          <AlignButton camera={camera} result={result} skipGoto label="Correct now" icon={<Crosshair />} />
        ) : verdict === 'too_far' ? (
          <AlignButton
            camera={camera}
            result={result}
            skipGoto={false}
            label="Re-send to preset"
            icon={<Send />}
          />
        ) : null}
        <CompareButton presetId={result.preset_id} onCompare={onCompare} primary={verdict === 'on_target'} />
      </Actions>
    </>
  );
}

function NoMatch({
  camera,
  result,
  onCompare,
}: {
  camera: Camera;
  result: AlignmentNoMatch;
  onCompare: (presetId: string) => void;
}) {
  return (
    <>
      <Message
        icon={<AlertCircle className="size-4 text-danger" aria-hidden />}
        title="View doesn’t match a saved view"
        detail={`Last preset: “${result.preset_name}”`}
      />
      <Actions>
        <AlignButton
          camera={camera}
          result={result}
          skipGoto={false}
          label={`Send to “${result.preset_name}”`}
          icon={<Send />}
        />
        <CompareButton presetId={result.preset_id} onCompare={onCompare} />
      </Actions>
    </>
  );
}

function CompareButton({
  presetId,
  onCompare,
  primary,
}: {
  presetId: string;
  onCompare: (presetId: string) => void;
  primary?: boolean;
}) {
  return (
    <Button size="sm" variant={primary ? 'secondary' : 'ghost'} onClick={() => onCompare(presetId)}>
      <Layers />
      Compare
    </Button>
  );
}

/**
 * Starts an alignment job. skipGoto: correct from where the camera is (within the safety limit); otherwise
 * send it to the preset first. Without calibration the camera cannot be corrected: link there instead.
 */
function AlignButton({
  camera,
  result,
  skipGoto,
  label,
  icon,
}: {
  camera: Camera;
  result: AlignmentMeasured | AlignmentNoMatch;
  skipGoto: boolean;
  label: string;
  icon: ReactNode;
}) {
  const align = useAlign(result.preset_id, camera.id);
  if (!camera.calibration) {
    return (
      <Button asChild size="sm" variant="outline">
        <Link to="/cameras/$cameraId" params={{ cameraId: camera.id }}>
          Calibrate first
        </Link>
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      disabled={align.isPending}
      onClick={() =>
        align.mutate(
          { skip_goto: skipGoto },
          {
            onSuccess: () =>
              toast(
                skipGoto
                  ? `Correcting ${camera.name}`
                  : `Sending ${camera.name} to “${result.preset_name}” and aligning`,
              ),
          },
        )
      }
    >
      {align.isPending ? <Loader2 className="animate-spin" /> : icon}
      {label}
    </Button>
  );
}
