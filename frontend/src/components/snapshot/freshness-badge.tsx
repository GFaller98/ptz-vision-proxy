import { Clock, Loader2 } from 'lucide-react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ago, clockTime, dateTime } from '@/lib/format';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

import { isStale } from './freshness';

export interface FreshnessBadgeProps {
  /** When the picture on screen arrived (ms since epoch). */
  updatedAt: number;
  /** Poll interval; false when polling is paused. */
  intervalMs: number | false;
  /** Last error, shown in the tooltip. */
  error?: Error | null;
  /** A new picture is on its way. Shows as a spinner once the picture is stale. */
  fetching?: boolean;
  className?: string;
}

/**
 * "8 s ago" over a picture; amber "Picture from 14:32" once it is stale, with a spinner while a newer one
 * loads. Fresh pictures never show the spinner: every poll would make it flicker.
 */
export function FreshnessBadge({ updatedAt, intervalMs, error, fetching, className }: FreshnessBadgeProps) {
  const now = useNow(1000);
  const age = now - updatedAt;
  const stale = isStale(age, intervalMs);
  const label = stale ? `Picture from ${clockTime(updatedAt)}` : ago(updatedAt, now);
  const updating = stale && fetching;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-stale={stale || undefined}
          aria-busy={updating || undefined}
          className={cn(
            'tabular inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] leading-none font-medium backdrop-blur-sm',
            stale ? 'bg-warning text-black' : 'bg-black/55 text-white',
            className,
          )}
        >
          {updating ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : (
            <Clock className="size-3" aria-hidden />
          )}
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-xs">
        <p>Picture taken {dateTime(updatedAt)}</p>
        {updating ? <p className="opacity-70">Getting a new picture</p> : null}
        {intervalMs === false ? <p className="opacity-70">Refresh paused</p> : null}
        {error ? <p className="mt-1 opacity-80">Last attempt failed: {error.message}</p> : null}
      </TooltipContent>
    </Tooltip>
  );
}
