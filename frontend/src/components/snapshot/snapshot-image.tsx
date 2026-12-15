import { useEffect } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

import { FreshnessBadge } from './freshness-badge';
import { MediaErrorState } from './media-error-state';
import { useSnapshot, type SnapshotState } from './use-snapshot';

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
  /** Called whenever the picture, error or loading state changes. */
  onState?: (state: SnapshotState) => void;
}

const BADGE_POSITION = {
  'top-right': 'top-2 right-2',
  'top-left': 'top-2 left-2',
  'bottom-right': 'bottom-2 right-2',
  'bottom-left': 'bottom-2 left-2',
} as const;

const FIT = { contain: 'object-contain', cover: 'object-cover', fill: 'object-fill' } as const;

/**
 * A camera's live picture. Never blanks and never dims once a picture arrived: a failed poll keeps the last
 * good frame and the badge turns amber when it gets old. Before the first picture it shows a skeleton; if
 * every retry fails before any picture, an error state with a countdown and "Retry now".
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
  onState,
}: SnapshotImageProps) {
  const state = useSnapshot(cameraId, width, { intervalMs, enabled });
  const { picture, error, fetching, nextAttemptAt, refetch } = state;

  useEffect(() => {
    onState?.(state);
    // Report only when something visible changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picture, error, fetching, nextAttemptAt]);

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
          {badge !== 'none' ? (
            <div className={cn('pointer-events-auto absolute', BADGE_POSITION[badge])}>
              <FreshnessBadge updatedAt={picture.at} intervalMs={intervalMs} error={error} />
            </div>
          ) : null}
        </>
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
    </div>
  );
}
