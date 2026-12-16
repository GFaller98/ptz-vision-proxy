import { History, Loader2, RotateCw } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';

import { useEvents } from '@/api/queries/events';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { LevelFilter } from './events-model';
import { useInView } from '@/lib/use-in-view';
import { useNow } from '@/lib/use-now';

import { EventRow } from './event-row';
import { dayLabel, flattenEvents, groupByDay } from './events-model';
import { useEventNames } from './use-event-names';
import { useScrollAnchor } from './use-scroll-anchor';

export interface ActivityFeedProps {
  cameraId?: string;
  level: LevelFilter;
  /** Show the camera on each row (global activity). */
  showCamera?: boolean;
}

/**
 * The activity list: newest first, grouped by day. Older events load when the end of the list comes into view.
 * The newest page refreshes every 15 s; new rows appear on top without moving what the reader looks at.
 */
export function ActivityFeed({ cameraId, level, showCamera }: ActivityFeedProps) {
  const query = useEvents({ cameraId, level: level === 'problems' ? 'problems' : undefined });
  const {
    data,
    error,
    isPending,
    isError,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  } = query;
  const names = useEventNames();
  const now = useNow(30_000);
  const events = useMemo(() => flattenEvents(data?.pages), [data]);
  const days = useMemo(() => groupByDay(events), [events]);
  const listRef = useRef<HTMLDivElement>(null);
  const [sentinelRef, atEnd] = useInView<HTMLDivElement>({ rootMargin: '400px' });

  useScrollAnchor(listRef, `${events[0]?.id ?? ''}:${events.length}`);

  // Keep loading while the end of the list is on screen (the level filter can leave a page nearly empty).
  useEffect(() => {
    if (atEnd && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [atEnd, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, events.length]);

  if (isPending) {
    return (
      <div className="grid gap-4 py-2" aria-busy="true" aria-label="Loading activity">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="flex gap-3">
            <Skeleton className="size-4 rounded-full" />
            <div className="grid flex-1 gap-1.5">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/4" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (isError && events.length === 0) {
    return (
      <ErrorState
        error={error}
        title="Could not load the activity"
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  if (events.length === 0 && !hasNextPage) {
    return (
      <EmptyState
        icon={History}
        title={level === 'problems' ? 'No warnings or errors' : 'Nothing has happened yet'}
        description={
          level === 'problems'
            ? 'Everything that happened went fine.'
            : 'Alignments, calibrations and changes show up here.'
        }
        className="border-dashed"
      />
    );
  }

  return (
    <div>
      <div ref={listRef} className="[overflow-anchor:none]">
        {days.map((day) => (
          <section key={day.key} aria-label={dayLabel(day.at, now)}>
            <h3 className="sticky top-0 z-[1] -mx-1 bg-background/95 px-1 pt-4 pb-1 text-xs font-medium text-muted-foreground backdrop-blur">
              {dayLabel(day.at, now)}
            </h3>
            {day.events.map((event) => (
              <div key={event.id} data-anchor-id={event.id} className="border-b last:border-b-0">
                <EventRow event={event} now={now} showCamera={showCamera} names={names} />
              </div>
            ))}
          </section>
        ))}
      </div>
      <div
        ref={sentinelRef}
        className="flex min-h-12 items-center justify-center py-3 text-xs text-muted-foreground"
      >
        {isFetchingNextPage ? (
          <span className="inline-flex items-center gap-2">
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            Loading older activity
          </span>
        ) : isFetchNextPageError ? (
          <span className="inline-flex items-center gap-2 text-destructive">
            Could not load older activity.
            <Button variant="outline" size="xs" onClick={() => void fetchNextPage()}>
              <RotateCw />
              Try again
            </Button>
          </span>
        ) : !hasNextPage && (data?.pages.length ?? 0) > 1 ? (
          <span>That is everything.</span>
        ) : null}
      </div>
    </div>
  );
}
