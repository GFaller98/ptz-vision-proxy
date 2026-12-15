import { Link } from '@tanstack/react-router';
import { AlertTriangle, CheckCircle2, Plug, Zap } from 'lucide-react';

import type { Camera } from '@/api/types';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { lightingCoverage } from './camera-status';
import { needsSnapshotUrlHint } from './picture-refresh';

const chip = 'inline-flex items-center gap-1 whitespace-nowrap';

/** Calibration, presets ready, Frigate port and lighting coverage, in one quiet line. */
export function TileMeta({ camera }: { camera: Camera }) {
  const coverage = lightingCoverage(camera);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
      {camera.calibration ? (
        <span className={chip}>
          <CheckCircle2 className="size-3.5 text-success" aria-hidden />
          Calibrated
        </span>
      ) : (
        <span className={cn(chip, 'text-warning-ink')}>
          <AlertTriangle className="size-3.5" aria-hidden />
          Not calibrated
        </span>
      )}
      <span
        className={cn(
          chip,
          'tabular',
          camera.presets_total > 0 && camera.presets_ready === 0 && 'text-warning-ink',
        )}
      >
        {camera.presets_ready}/{camera.presets_total} presets ready
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className={cn(chip, 'tabular', !camera.proxy_running && 'font-medium text-danger-ink')}>
            <Plug className="size-3.5" aria-hidden />
            Port {camera.proxy_port}
            {camera.proxy_running ? '' : ' · stopped'}
          </span>
        </TooltipTrigger>
        <TooltipContent>
          {camera.proxy_running
            ? 'Frigate connects to this port'
            : 'The ONVIF proxy for Frigate is not running on this port'}
        </TooltipContent>
      </Tooltip>
      {coverage[0] && coverage[0].total > 0 ? (
        <span className="ml-auto inline-flex items-center gap-1" aria-label="Lighting coverage">
          {coverage.map(({ state, covered, total }) => {
            const Icon = state.icon;
            return (
              <Tooltip key={state.id}>
                <TooltipTrigger asChild>
                  <span
                    data-covered={covered > 0 || undefined}
                    className={cn(
                      'inline-flex size-5 items-center justify-center rounded',
                      covered > 0 ? 'bg-muted text-foreground' : 'text-muted-foreground/50',
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden />
                    <span className="sr-only">
                      {state.label}: {covered} of {total}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent>
                  {state.label}: {covered === 0 ? 'no saved view' : `${covered} of ${total} presets`}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </span>
      ) : null}
    </div>
  );
}

/** RTSP-only cameras answer slowly: suggest a go2rtc snapshot URL. */
export function SnapshotUrlHint({ camera }: { camera: Camera }) {
  if (!needsSnapshotUrlHint(camera)) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to="/cameras/$cameraId/settings"
          params={{ cameraId: camera.id }}
          className="inline-flex items-center gap-1 rounded-md bg-black/55 px-1.5 py-0.5 text-[11px] leading-none font-medium text-white backdrop-blur-sm hover:bg-black/70"
        >
          <Zap className="size-3" aria-hidden />
          Faster pictures
        </Link>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-xs">
        Add a go2rtc snapshot URL for faster pictures. This camera only has an RTSP stream, so each picture
        decodes video on the server.
      </TooltipContent>
    </Tooltip>
  );
}
