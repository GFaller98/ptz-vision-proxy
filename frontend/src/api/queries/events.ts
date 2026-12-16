import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { useEffect } from 'react';

import { apiFetch } from '../client';
import { qk, type EventFilter } from '../keys';
import type { ActivityEvent } from '../types';

export const EVENTS_PAGE_SIZE = 50;

function fetchEvents(filter: EventFilter, before: string | undefined, signal: AbortSignal) {
  const params = new URLSearchParams({ limit: String(EVENTS_PAGE_SIZE) });
  if (filter.cameraId) params.set('camera_id', filter.cameraId);
  if (before) params.set('before', before);
  return apiFetch<ActivityEvent[]>(`/api/events?${params}`, { signal });
}

/**
 * Activity, newest first. Older pages load with `before` = id of the last event shown. The list itself does
 * not poll: a refetch of an infinite query downloads every loaded page again. useEvents polls the newest
 * page (eventsHeadQuery) and merges new rows on top.
 * level 'problems' keeps warnings and errors (filtered here; the API has no level filter).
 */
export const eventsQuery = (filter: EventFilter = {}) =>
  infiniteQueryOptions({
    queryKey: qk.events(filter),
    queryFn: ({ pageParam, signal }) => fetchEvents(filter, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.length === EVENTS_PAGE_SIZE ? last.at(-1)?.id : undefined),
    select: (data) =>
      filter.level === 'problems'
        ? {
            ...data,
            pages: data.pages.map((page) => page.filter((e) => e.level === 'warning' || e.level === 'error')),
          }
        : data,
  });

/** The newest page alone, polled every 15 s. */
export const eventsHeadQuery = (filter: EventFilter = {}) =>
  queryOptions({
    queryKey: [...qk.events(filter), 'head'] as const,
    queryFn: ({ signal }) => fetchEvents(filter, undefined, signal),
    refetchInterval: 15_000,
  });

type EventPages = InfiniteData<ActivityEvent[], string | undefined>;

/** Puts rows from a fresh newest page on top of the loaded pages. Exported for tests. */
export function mergeNewest(old: EventPages | undefined, head: ActivityEvent[]): EventPages | undefined {
  if (!old) return old;
  const known = new Set(old.pages.flat().map((event) => event.id));
  const fresh = head.filter((event) => !known.has(event.id));
  if (fresh.length === 0) return old;
  // No overlap at all: more than a page arrived since the last poll, so the loaded pages have a gap. Start over.
  if (fresh.length === head.length && known.size > 0) return { pages: [head], pageParams: [undefined] };
  const [first = [], ...rest] = old.pages;
  return { ...old, pages: [[...fresh, ...first], ...rest] };
}

/** The activity list with new rows merged on top every 15 s, without downloading older pages again. */
export function useEvents(filter: EventFilter = {}) {
  const queryClient = useQueryClient();
  const { cameraId, level } = filter;
  const query = useInfiniteQuery(eventsQuery(filter));
  const head = useQuery({ ...eventsHeadQuery(filter), enabled: query.isSuccess });
  const headData = head.data;
  useEffect(() => {
    if (!headData) return;
    queryClient.setQueryData<EventPages>(qk.events({ cameraId, level }), (old) => mergeNewest(old, headData));
  }, [headData, queryClient, cameraId, level]);
  return query;
}
