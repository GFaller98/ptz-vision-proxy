import { Link } from '@tanstack/react-router';
import { CircleAlert, CircleCheck, CircleX, Info, type LucideIcon } from 'lucide-react';

import type { ActivityEvent, EventLevel } from '@/api/types';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ago, dateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

const LEVEL: Record<EventLevel, { icon: LucideIcon; className: string; label: string }> = {
  info: { icon: Info, className: 'text-info', label: 'Info' },
  success: { icon: CircleCheck, className: 'text-success', label: 'Success' },
  warning: { icon: CircleAlert, className: 'text-warning', label: 'Warning' },
  error: { icon: CircleX, className: 'text-danger', label: 'Error' },
};

export interface EventNames {
  camera?: (id: string) => string | undefined;
  preset?: (id: string) => string | undefined;
}

export interface EventRowProps {
  event: ActivityEvent;
  now: number;
  /** Show which camera the event belongs to (global activity). */
  showCamera?: boolean;
  names?: EventNames;
  dense?: boolean;
}

/** One activity line: level icon, message, camera and preset links, time. */
export function EventRow({ event, now, showCamera, names, dense }: EventRowProps) {
  const level = LEVEL[event.level];
  const Icon = level.icon;
  const cameraName = event.camera_id ? names?.camera?.(event.camera_id) : undefined;
  const presetName = event.preset_id ? names?.preset?.(event.preset_id) : undefined;
  const fromFrigate = (event.details as { source?: unknown }).source === 'frigate';
  // Server messages often start with "Preset: ". The preset link below already names it.
  const prefix = presetName ? `${presetName}: ` : null;
  const message =
    prefix && event.message.startsWith(prefix) && event.message.length > prefix.length
      ? event.message.slice(prefix.length).replace(/^./, (c) => c.toUpperCase())
      : event.message;

  return (
    <div className={cn('flex gap-3', dense ? 'py-2' : 'py-2.5')}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', level.className)} aria-label={level.label} />
      <div className="min-w-0 flex-1">
        <p className={cn('break-words', dense ? 'text-xs' : 'text-sm')}>{message}</p>
        {(showCamera && event.camera_id) || (event.preset_id && presetName) || fromFrigate ? (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {showCamera && event.camera_id ? (
              cameraName ? (
                <Link
                  to="/cameras/$cameraId"
                  params={{ cameraId: event.camera_id }}
                  className="font-medium text-foreground/80 hover:underline"
                >
                  {cameraName}
                </Link>
              ) : (
                <span>Deleted camera</span>
              )
            ) : null}
            {event.preset_id && presetName ? (
              <Link
                to="/presets/$presetId"
                params={{ presetId: event.preset_id }}
                className="hover:text-foreground hover:underline"
              >
                {presetName}
              </Link>
            ) : null}
            {fromFrigate ? <span>from Frigate</span> : null}
          </div>
        ) : null}
      </div>
      {event.created_at ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <time
              dateTime={event.created_at}
              tabIndex={0}
              className={cn(
                'tabular shrink-0 text-muted-foreground outline-none',
                dense ? 'text-[11px]' : 'text-xs',
              )}
            >
              {ago(event.created_at, now)}
            </time>
          </TooltipTrigger>
          <TooltipContent side="left">{dateTime(event.created_at)}</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
}
