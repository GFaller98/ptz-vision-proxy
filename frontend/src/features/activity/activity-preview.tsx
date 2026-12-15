import { Link } from '@tanstack/react-router';
import { ArrowRight, History } from 'lucide-react';
import { useMemo } from 'react';

import { useEvents } from '@/api/queries/events';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useNow } from '@/lib/use-now';

import { flattenEvents } from './events-model';
import { EventRow } from './event-row';
import { useEventNames } from './use-event-names';

/** The camera's latest events, in the side rail. Shares its cache with the camera's Activity tab. */
export function ActivityPreview({ cameraId, limit = 8 }: { cameraId: string; limit?: number }) {
  const { data, isPending, isError, error } = useEvents({ cameraId });
  const events = useMemo(() => flattenEvents(data?.pages).slice(0, limit), [data, limit]);
  const names = useEventNames();
  const now = useNow(30_000);

  return (
    <Card className="gap-2 py-4">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-sm">
          <History className="size-4 text-muted-foreground" aria-hidden />
          Activity
        </CardTitle>
        <CardAction>
          <Button variant="ghost" size="xs" asChild>
            <Link to="/cameras/$cameraId/activity" params={{ cameraId }}>
              All activity
              <ArrowRight />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="px-4">
        {isPending ? (
          <div className="grid gap-3 py-1">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-8 w-full" />
            ))}
          </div>
        ) : isError && events.length === 0 ? (
          <p className="text-xs text-destructive">Could not load the activity: {error.message}</p>
        ) : events.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">Nothing has happened yet.</p>
        ) : (
          <div className="divide-y">
            {events.map((event) => (
              <EventRow key={event.id} event={event} now={now} names={names} dense />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
