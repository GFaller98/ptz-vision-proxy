import { Clock } from 'lucide-react';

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
  className?: string;
}

/** "8 s ago" over a picture; amber "Picture from 14:32" once it is stale. */
export function FreshnessBadge({ updatedAt, intervalMs, error, className }: FreshnessBadgeProps) {
  const now = useNow(1000);
  const age = now - updatedAt;
  const stale = isStale(age, intervalMs);
  const label = stale ? `Picture from ${clockTime(updatedAt)}` : ago(updatedAt, now);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-stale={stale || undefined}
          className={cn(
            'tabular inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] leading-none font-medium backdrop-blur-sm',
            stale ? 'bg-warning text-black' : 'bg-black/55 text-white',
            className,
          )}
        >
          <Clock className="size-3" aria-hidden />
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-xs">
        <p>Picture taken {dateTime(updatedAt)}</p>
        {intervalMs === false ? <p className="opacity-70">Refresh paused</p> : null}
        {error ? <p className="mt-1 opacity-80">Last attempt failed: {error.message}</p> : null}
      </TooltipContent>
    </Tooltip>
  );
}
