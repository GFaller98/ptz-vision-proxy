import { History, Loader2, RotateCw } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ago, clockTime, dateTime } from '@/lib/format';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

import { FreshnessBadge } from './freshness-badge';
import { MediaErrorState } from './media-error-state';
import { useLiveVideo, type LiveStatus } from './use-live-video';
import { useSnapshot, type KeptPicture, type SnapshotState } from './use-snapshot';

export interface SnapshotImageProps {
  cameraId: string;
  /** Picture width requested from the server (640 or 960 on tiles, 1280 on the camera and preset pages). */
  width: number;
  /** Poll interval in ms; false pauses polling (the last picture stays). */
  intervalMs: number | false;
  /** false: no requests (off-screen, disabled camera, staggered start). A cached picture still shows. */
  enabled?: boolean;
  className?: string;
  /** How the picture fills the box. 'contain' letterboxes on black (default); 'fill' when the box already has the picture's aspect ratio. */
  fit?: 'contain' | 'cover' | 'fill';
  /** Where the "8 s ago" badge sits; 'none' hides it (the caller shows freshness elsewhere). */
  badge?: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left' | 'none';
  alt?: string;
  compact?: boolean;
  /** Before the first live picture, show the one the server kept (default true). Off where people edit on the picture. */
  kept?: boolean;
  /**
   * Play live video over the picture (the camera's snapshot URL is go2rtc's; see Camera.live_preview). The
   * picture stays underneath until the video plays and again if it drops; while video plays, pictures are only
   * fetched every LIVE_PICTURE_INTERVAL_MS.
   */
  live?: boolean;
  /** Called whenever the picture, error, loading or live state changes. */
  onState?: (state: SnapshotState & { live: LiveStatus }) => void;
}

/** While live video plays, the picture underneath (kept for when the video drops) refreshes this slowly. */
export const LIVE_PICTURE_INTERVAL_MS = 30_000;

const BADGE_POSITION = {
  'top-right': 'top-2 right-2',
  'top-left': 'top-2 left-2',
  'bottom-right': 'bottom-2 right-2',
  'bottom-left': 'bottom-2 left-2',
} as const;

const FIT = { contain: 'object-contain', cover: 'object-cover', fill: 'object-fill' } as const;

/**
 * A camera's live picture. Never blanks and never dims once a picture arrived: a failed poll keeps the last
 * good frame and the badge turns amber when it gets old. Before the first live picture it shows the picture
 * the server kept (dimmed and labelled, "Loading live picture"), else a skeleton; if every retry fails before
 * any picture, the kept picture stays with a "Retry" button, or an error state with a countdown.
 *
 * The component fills its parent (size-full); give the parent the size and aspect ratio.
 */
export function SnapshotImage({
  cameraId,
  width,
  intervalMs,
  enabled = true,
  className,
  fit = 'contain',
  badge = 'top-right',
  alt = 'Live camera picture',
  compact,
  kept: wantKept = true,
  live = false,
  onState,
}: SnapshotImageProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const liveStatus = useLiveVideo(videoRef, cameraId, live && enabled);
  const playing = liveStatus === 'playing';
  const pollMs =
    playing && intervalMs !== false ? Math.max(intervalMs, LIVE_PICTURE_INTERVAL_MS) : intervalMs;
  const state = useSnapshot(cameraId, width, { intervalMs: pollMs, enabled, kept: wantKept });
  const { picture, kept, error, fetching, nextAttemptAt, refetch } = state;

  useEffect(() => {
    onState?.({ ...state, live: liveStatus });
    // Report only when something visible changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picture, kept, error, fetching, nextAttemptAt, liveStatus]);

  return (
    <div className={cn('relative size-full overflow-hidden bg-stage', className)}>
      {picture ? (
        <>
          <img
            src={picture.url}
            alt={alt}
            width={picture.width}
            height={picture.height}
            draggable={false}
            className={cn('size-full select-none', FIT[fit])}
          />
          {badge !== 'none' && !playing ? (
            <div className={cn('pointer-events-auto absolute', BADGE_POSITION[badge])}>
              <FreshnessBadge
                updatedAt={picture.at}
                intervalMs={intervalMs}
                error={error}
                fetching={fetching}
              />
            </div>
          ) : null}
        </>
      ) : kept ? (
        <KeptPictureView
          kept={kept}
          alt={alt}
          fit={fit}
          error={error}
          retrying={fetching}
          onRetry={refetch}
          compact={compact}
          showAge={badge !== 'none'}
        />
      ) : error ? (
        <MediaErrorState
          error={error}
          nextAttemptAt={nextAttemptAt}
          onRetry={refetch}
          retrying={fetching}
          compact={compact}
        />
      ) : (
        <div className="relative size-full" role="status" aria-label="Loading picture">
          <Skeleton className="size-full rounded-none bg-zinc-800/80" />
          <span className="absolute inset-0 flex items-center justify-center text-xs text-zinc-400">
            Loading picture
          </span>
        </div>
      )}
      {live ? (
        <video
          ref={videoRef}
          muted
          autoPlay
          playsInline
          aria-label={alt}
          aria-hidden={!playing}
          data-live={liveStatus}
          className={cn(
            'absolute inset-0 size-full bg-stage transition-opacity duration-300',
            FIT[fit],
            playing ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
        />
      ) : null}
      {playing && badge !== 'none' ? (
        <div className={cn('absolute', BADGE_POSITION[badge])}>
          <LiveBadge />
        </div>
      ) : null}
    </div>
  );
}

/** "Live" over a playing video, in place of the picture's age. */
export function LiveBadge({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] leading-none font-medium text-white backdrop-blur-sm',
        className,
      )}
    >
      <span className="size-1.5 animate-pulse rounded-full bg-danger" aria-hidden />
      Live
    </span>
  );
}

/**
 * The picture the server kept, while the live one loads: dimmed, with its age in the corner and what is
 * happening in the middle, so nobody mistakes it for the live view.
 */
function KeptPictureView({
  kept,
  alt,
  fit,
  error,
  retrying,
  onRetry,
  compact,
  showAge,
}: {
  kept: KeptPicture;
  alt: string;
  fit: 'contain' | 'cover' | 'fill';
  error: Error | null;
  retrying: boolean;
  onRetry: () => void;
  compact?: boolean;
  showAge: boolean;
}) {
  const now = useNow(1000);
  const what = kept.source === 'saved_view' ? 'Saved view' : 'Saved picture';
  const when = now - kept.at < 12 * 3_600_000 ? clockTime(kept.at) : ago(kept.at, now);
  return (
    <div className="relative size-full" data-kept={kept.source}>
      <img
        src={kept.url}
        alt={`${alt} (${what.toLowerCase()} from ${when})`}
        width={kept.width}
        height={kept.height}
        draggable={false}
        className={cn('size-full brightness-[0.6] saturate-50 select-none', FIT[fit])}
      />
      {showAge ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="tabular absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] leading-none font-medium text-white backdrop-blur-sm">
              <History className="size-3" aria-hidden />
              {what} · {when}
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-xs">
            {kept.source === 'saved_view'
              ? `The preset's saved view, from ${dateTime(kept.at)}. No live picture has arrived since the server started.`
              : `The last picture the server got, at ${dateTime(kept.at)}. It is not live.`}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <div className="absolute inset-0 flex items-center justify-center p-3">
        {error && !retrying ? (
          <div
            role="alert"
            className="flex max-w-[90%] flex-col items-center gap-1.5 rounded-lg bg-black/70 px-3 py-2 text-center text-white backdrop-blur-sm"
          >
            <p className={cn('font-medium', compact ? 'text-xs' : 'text-sm')}>Live picture unavailable</p>
            <p className="line-clamp-2 text-[11px] text-zinc-300">{error.message}</p>
            <Button size="sm" variant="secondary" className="h-7 px-2 text-xs" onClick={onRetry}>
              <RotateCw className="size-3.5" />
              Retry now
            </Button>
          </div>
        ) : (
          <span
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-sm"
          >
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            Loading live picture
          </span>
        )}
      </div>
    </div>
  );
}
