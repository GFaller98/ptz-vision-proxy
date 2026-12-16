import { FlaskConical } from 'lucide-react';

import type { Camera } from '@/api/types';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { shortDriverLabel } from './camera-status';

/** Driver over a picture: short vendor and model, or "Simulated". Full label in the tooltip. */
export function DriverBadge({
  camera,
  className,
}: {
  camera: Pick<Camera, 'driver' | 'driver_label'>;
  className?: string;
}) {
  const simulated = camera.driver === 'simulation';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            'inline-flex max-w-48 items-center gap-1 truncate rounded-md px-1.5 py-0.5 text-[11px] leading-none font-medium backdrop-blur-sm',
            simulated ? 'bg-info/85 text-white' : 'bg-black/55 text-white',
            className,
          )}
        >
          {simulated ? <FlaskConical className="size-3" aria-hidden /> : null}
          <span className="truncate">{simulated ? 'Simulated' : shortDriverLabel(camera.driver_label)}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">{camera.driver_label}</TooltipContent>
    </Tooltip>
  );
}
