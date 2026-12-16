import { useQuery } from '@tanstack/react-query';
import { PowerOff, RefreshCw, ScanSearch, Video, VideoOff } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';

import { alignmentQuery } from '@/api/queries/alignment';
import type { Camera, LiveLighting } from '@/api/types';
import { JobOverlay } from '@/components/job/job-overlay';
import { FreshnessBadge } from '@/components/snapshot/freshness-badge';
import { LiveBadge, SnapshotImage } from '@/components/snapshot/snapshot-image';
import { liveVideoSupported, type LiveStatus } from '@/components/snapshot/use-live-video';
import type { SnapshotState } from '@/components/snapshot/use-snapshot';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { lightingInfo } from '@/lib/lighting';
import { useShortcut } from '@/lib/shortcuts';
import { useLocalStorage } from '@/lib/use-local-storage';
import { cn } from '@/lib/utils';

import { AlignmentReadout } from './alignment-readout';
import { STAGE_WIDTH } from './camera-status-chips';
import { hasSavedViews, stageInterval } from './preset-status';
import { useNudgeStep } from './nudge-step';
import { PtzPad } from './ptz-pad';
import { useNudge, type NudgeDirection } from './use-camera-actions';
import { useCameraJob } from './use-camera-job';

const KEY_DIRECTION: Record<string, NudgeDirection> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

function StageButton({
  label,
  onClick,
  busy,
  pressed,
  icon: Icon,
}: {
  label: string;
  onClick: () => void;
  busy?: boolean;
  pressed?: boolean;
  icon: typeof RefreshCw;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          className="flex size-7 items-center justify-center rounded-md text-white/85 transition-colors outline-none hover:bg-white/15 hover:text-white focus-visible:ring-2 focus-visible:ring-white/70"
        >
          <Icon className={cn('size-4', busy && 'animate-spin')} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function LightingTag({ lighting }: { lighting: LiveLighting }) {
  const info = lightingInfo(lighting.state);
  const Icon = info.icon;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="inline-flex items-center gap-1 rounded-md bg-black/55 px-1.5 py-0.5 text-[11px] leading-none font-medium text-white backdrop-blur-sm"
        >
          <Icon className="size-3" aria-hidden />
          {info.short}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        The camera sees {info.label.toLowerCase()} now
        {lighting.borderline ? ', close to the edge of another lighting state' : ''}.
      </TooltipContent>
    </Tooltip>
  );
}

export interface CameraStageProps {
  camera: Camera;
  /** Reports the picture state (the simulator card reads the live lighting from it). */
  onPicture?: (state: SnapshotState) => void;
  className?: string;
}

/**
 * The live picture, large, with what matters drawn over it: picture age, lighting, refresh and
 * measure (all top right), the job's progress (top edge, while it runs), the alignment readout (bottom left) and
 * the pan and tilt pad (bottom right). Arrow keys move the camera while the picture has focus.
 */
export function CameraStage({ camera, onPicture, className }: CameraStageProps) {
  const { running } = useCameraJob(camera.id);
  const [picture, setPicture] = useState<(SnapshotState & { live: LiveStatus }) | null>(null);
  // Live video is on by default where the camera has it; the choice is kept per browser.
  const [liveChosen, setLiveChosen] = useLocalStorage<boolean>('ptz.stageLive', true, (value) =>
    typeof value === 'boolean' ? value : undefined,
  );
  const liveAvailable = camera.enabled && camera.live_preview && liveVideoSupported();
  const live = liveAvailable && liveChosen;
  const playing = picture?.live === 'playing';
  const [, , px] = useNudgeStep();
  const nudge = useNudge(camera.id);
  const intervalMs = stageInterval(camera, running);
  const measurable = camera.enabled && !running && hasSavedViews(camera);
  const alignment = useQuery({ ...alignmentQuery(camera.id), enabled: measurable });

  useShortcut('arrows', null, { description: 'Move the camera (picture focused)', group: 'Camera' });

  const move = (direction: NudgeDirection, step: number) => {
    if (!camera.enabled || running || nudge.isPending) return;
    nudge.mutate({ direction, px: step });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = KEY_DIRECTION[event.key];
    if (!direction || event.target !== event.currentTarget) return;
    event.preventDefault();
    move(direction, px);
  };

  const padDisabledReason = !camera.enabled ? 'Camera disabled' : running ? 'Wait for the job' : undefined;

  return (
    // The focusable picture takes the arrow keys to move the camera (its label says so).
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role="group"
      aria-label={`${camera.name} live picture. Arrow keys move the camera.`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className={cn(
        'relative aspect-video w-full overflow-hidden rounded-xl bg-stage shadow-sm ring-1 ring-black/5 outline-none focus-visible:ring-2 focus-visible:ring-ring dark:ring-white/10',
        className,
      )}
    >
      <SnapshotImage
        cameraId={camera.id}
        width={STAGE_WIDTH}
        intervalMs={intervalMs}
        enabled={camera.enabled}
        badge="none"
        live={live}
        alt={`Live picture from ${camera.name}`}
        onState={(state) => {
          setPicture(state);
          onPicture?.(state);
        }}
      />

      {!camera.enabled ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-stage/80 text-center text-sm text-zinc-300">
          <PowerOff className="size-6 text-zinc-500" aria-hidden />
          This camera is disabled
        </div>
      ) : null}

      {/* Top right: cameras usually burn their clock into the top left corner. */}
      <div className="absolute top-2 right-2 flex items-center gap-1.5">
        {playing ? (
          <LiveBadge />
        ) : picture?.picture ? (
          <>
            <FreshnessBadge
              updatedAt={picture.picture.at}
              intervalMs={intervalMs}
              error={picture.error}
              fetching={picture.fetching}
            />
            {picture.picture.lighting ? <LightingTag lighting={picture.picture.lighting} /> : null}
          </>
        ) : null}
        {camera.enabled ? (
          <div className="flex items-center gap-0.5 rounded-lg bg-black/55 p-0.5 backdrop-blur-md">
            {liveAvailable ? (
              <StageButton
                label={live ? 'Show pictures instead of live video' : 'Show live video'}
                icon={live ? Video : VideoOff}
                pressed={live}
                onClick={() => setLiveChosen(!live)}
              />
            ) : null}
            <StageButton
              label="Refresh picture"
              icon={RefreshCw}
              busy={picture?.fetching}
              onClick={() => picture?.refetch()}
            />
            {measurable ? (
              <StageButton
                label="Measure alignment now"
                icon={ScanSearch}
                busy={alignment.isFetching}
                onClick={() => void alignment.refetch()}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      <JobOverlay cameraId={camera.id} className="absolute inset-x-0 top-0 z-10" />

      <div className="pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-9rem)]">
        <AlignmentReadout cameraId={camera.id} query={alignment} active={measurable} />
      </div>

      {camera.enabled ? (
        <PtzPad
          className="absolute right-3 bottom-3"
          onNudge={move}
          pending={nudge.isPending}
          disabled={running}
          disabledReason={padDisabledReason}
        />
      ) : null}
    </div>
  );
}
