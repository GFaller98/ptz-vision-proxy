import { Clock, Ghost, Home, Loader2 } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import { toast } from 'sonner';

import { FrameViewer, type Box } from '@/components/frame-viewer';
import { JobOverlay } from '@/components/job/job-overlay';
import { isRunning, useJob } from '@/components/job/use-job-watcher';
import { SnapshotImage } from '@/components/snapshot/snapshot-image';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Slider } from '@/components/ui/slider';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { PtzPad, useNudgeStep } from '@/features/camera/ptz-pad';
import { useGotoPreset, useNudge, type NudgeDirection } from '@/features/camera/use-camera-actions';
import { lightingInfo } from '@/lib/lighting';
import { useShortcut } from '@/lib/shortcuts';
import { cn } from '@/lib/utils';

import { DeadZoneLayer, LiveMatchLayer } from './canvas-layers';
import { CanvasToolbar } from './canvas-toolbar';
import { GRADE } from './grade';
import { LandmarkLayer } from './landmark-layer';
import { useStudio } from './studio-context';
import { pointToMaster } from './studio-geometry';
import { STUDIO_PICTURE_WIDTH } from './use-live-lighting';
import { useAddLandmark, useDeleteLandmark, usePatchLandmark } from './use-preset-mutations';

/** Live picture refresh while the studio shows it. */
export const LIVE_INTERVAL_MS = 2_500;

const ARROW_DIRECTIONS: Record<string, NudgeDirection> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};
const LARGE_STEP_PX = 120;

/**
 * The studio's workspace: the picture (live by default, or a saved sample), landmark boxes, dead zones and the
 * clock, the PTZ pad and the tools. Everything is edited in place.
 */
export function StudioCanvas() {
  const studio = useStudio();
  const {
    preset,
    camera,
    view,
    shownSample,
    tool,
    setTool,
    layers,
    frame,
    hasMaster,
    shift,
    save,
    deadZones,
  } = studio;
  const cameraId = preset.camera.id;
  const addLandmark = useAddLandmark(preset.id);
  const patchLandmark = usePatchLandmark(preset.id);
  const deleteLandmark = useDeleteLandmark(preset.id);
  const nudge = useNudge(cameraId);
  const gotoPreset = useGotoPreset(cameraId);
  const { data: job } = useJob(cameraId, { idlePollMs: 2_500 });
  const [, , stepPx] = useNudgeStep();
  const busy = isRunning(job);
  const live = view === 'live';
  // Hovering the clock callout shows exactly which cells "Ignore the clock" adds.
  const [clockPreview, setClockPreview] = useState(false);
  const enabled = camera?.enabled !== false;

  const placeLandmark = async (x: number, y: number) => {
    // One placement at a time: a second quick click must not save the main view twice.
    if (save.saving || addLandmark.isPending) return;
    let landmarkShift = shift;
    if (!hasMaster) {
      // Landmarks are graded on the main sample, so the first one saves the view first.
      const saved = await save.saveView();
      if (!saved) return;
      landmarkShift = [0, 0];
    }
    const point = pointToMaster({ x, y }, frame, landmarkShift);
    addLandmark.mutate(point, {
      onSuccess: ({ landmark, preset: next }) => {
        const number = next.landmark_list.findIndex((m) => m.id === landmark.id) + 1;
        const grade = GRADE[landmark.badge];
        const show =
          landmark.badge === 'green'
            ? toast.success
            : landmark.badge === 'yellow'
              ? toast.warning
              : toast.error;
        show(`Landmark ${number}: ${grade.label.toLowerCase()}`, { description: landmark.reason });
        studio.setSelectedId(landmark.id);
      },
    });
  };

  const commitBox = (id: string, box: Box) =>
    patchLandmark.mutateAsync(
      { id, ...box },
      {
        onSuccess: (next) => {
          const landmark = next.landmark_list.find((m) => m.id === id);
          if (landmark && landmark.badge !== 'green') {
            toast.warning(`${landmark.label}: ${GRADE[landmark.badge].label.toLowerCase()}`, {
              description: landmark.reason,
            });
          }
        },
      },
    );

  const removeLandmark = (id: string) => {
    if (studio.selectedId === id) studio.setSelectedId(null);
    deleteLandmark.mutate(id);
  };

  const sendNudge = (direction: NudgeDirection, px: number) => {
    // One move at a time, or held keys and fast clicks queue up moves and the camera overshoots.
    if (busy || !enabled || nudge.isPending) return;
    if (!live) studio.showView('live');
    studio.setLiveShift(null); // the last measurement no longer holds once the camera moves
    nudge.mutate({ direction, px });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = ARROW_DIRECTIONS[event.key];
    if (!direction || event.defaultPrevented) return;
    event.preventDefault();
    if (event.repeat) return;
    sendNudge(direction, event.shiftKey ? LARGE_STEP_PX : stepPx);
  };

  // Listed in the shortcuts dialog; the focused canvas handles the keys itself.
  useShortcut('arrows', null, {
    description: 'Move the camera (canvas focused; Shift for large steps)',
    group: 'Studio',
  });

  const base = live ? (
    <SnapshotImage
      cameraId={cameraId}
      width={STUDIO_PICTURE_WIDTH}
      intervalMs={studio.livePaused ? false : LIVE_INTERVAL_MS}
      enabled={enabled}
      fit="fill"
      badge="top-right"
      kept={false}
      live={preset.camera.live_preview && !studio.livePaused}
      alt={`Live picture of ${preset.camera.name}`}
      onState={(state) => {
        if (state.picture) studio.setLiveSize({ width: state.picture.width, height: state.picture.height });
      }}
    />
  ) : (
    (shownSample?.image_url ?? '')
  );

  const onion =
    live && studio.onion > 0 && studio.onionSample
      ? { src: studio.onionSample.image_url, opacity: studio.onion, blend: 'normal' as const }
      : null;

  const cursor = tool === 'landmark' ? 'crosshair' : tool === 'deadzone' ? 'cell' : undefined;
  const brushing = tool === 'deadzone';

  return (
    <section
      aria-label="Picture"
      data-studio-canvas
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950"
    >
      <CanvasToolbar />
      <div className="relative min-h-[240px] flex-1 overflow-hidden p-2 sm:p-3">
        <FrameViewer
          fill
          base={base}
          frame={frame}
          overlay={onion}
          cursor={cursor}
          focusable
          aria-label={`${preset.name}: ${live ? 'live picture' : `saved ${shownSample?.label ?? ''} sample`}`}
          onKeyDown={onKeyDown}
          onPointer={
            tool === 'landmark'
              ? (x, y) => void placeLandmark(x, y)
              : tool === 'select'
                ? () => studio.setSelectedId(null)
                : undefined
          }
          onPointerEvent={brushing ? deadZones.onPointerEvent : undefined}
          stageClassName="rounded-sm shadow-[0_0_0_1px_rgb(255_255_255/0.06)]"
          layers={
            <>
              <DeadZoneLayer
                cells={deadZones.cells}
                overlayCells={preset.overlay_cells}
                showCells={layers.deadzones || brushing}
                showClock={layers.clock || brushing || clockPreview}
                brushing={brushing}
                hoverCell={deadZones.hoverCell}
              />
              {live && layers.match && studio.lastCheck ? <LiveMatchLayer check={studio.lastCheck} /> : null}
              {layers.landmarks ? (
                <LandmarkLayer interactive={!brushing} onCommit={commitBox} onDelete={removeLandmark} />
              ) : null}
            </>
          }
        />

        <JobOverlay cameraId={cameraId} idlePollMs={2_500} className="absolute inset-x-0 top-0 z-20" />

        <CanvasHint
          tool={tool}
          onSelectTool={setTool}
          clockPending={preset.overlay_cells.length > 0 && !deadZones.clockMarked}
          onIgnoreClock={() => {
            setClockPreview(false);
            deadZones.ignoreClock();
          }}
          onPreviewClock={setClockPreview}
          clockCells={preset.overlay_cells.length}
          saving={addLandmark.isPending || save.saving}
        />

        {live && hasMaster ? <OnionControl /> : null}

        <div className="absolute right-3 bottom-3 z-10 flex flex-col items-end gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="sm"
                variant="secondary"
                aria-label="Go to preset"
                className="h-7 bg-black/55 px-2 text-xs text-white ring-1 ring-white/10 backdrop-blur-md hover:bg-black/70"
                disabled={busy || !enabled || gotoPreset.isPending}
                onClick={() => {
                  if (!live) studio.showView('live');
                  studio.setLiveShift(null);
                  gotoPreset.mutate(preset.id);
                }}
              >
                {gotoPreset.isPending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Home className="size-3.5" />
                )}
                <span className="hidden sm:inline">Go to preset</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">Send the camera to this preset (no fine alignment)</TooltipContent>
          </Tooltip>
          <PtzPad
            onNudge={sendNudge}
            pending={nudge.isPending}
            disabled={busy || !enabled}
            disabledReason={busy ? 'A job is moving the camera' : !enabled ? 'Camera disabled' : undefined}
          />
        </div>
      </div>
    </section>
  );
}

function CanvasHint({
  tool,
  onSelectTool,
  clockPending,
  onIgnoreClock,
  onPreviewClock,
  clockCells,
  saving,
}: {
  tool: string;
  onSelectTool: (tool: 'select') => void;
  clockPending: boolean;
  onIgnoreClock: () => void;
  onPreviewClock: (show: boolean) => void;
  clockCells: number;
  saving: boolean;
}) {
  const { hasMaster, view, shownSample, preset } = useStudio();
  let text: string | null = null;
  if (tool === 'landmark') {
    text = hasMaster
      ? 'Click a fixed detail: a corner, a sign, a post. Avoid trees, water and screens.'
      : 'Click a fixed detail. The first landmark saves this view as the main sample.';
  } else if (tool === 'deadzone') {
    text = 'Paint over areas that move on their own (TV, plants, street). Alt or right-click erases.';
  } else if (view !== 'live' && shownSample) {
    text = `Saved sample “${shownSample.label}”. Boxes follow its offset; edits apply to every sample.`;
  } else if (!hasMaster && preset.landmark_list.length === 0) {
    text = 'Point the camera with the pad, then save this view or add a landmark.';
  }
  if (!text && !clockPending && !saving) return null;

  return (
    <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex max-w-[min(32rem,calc(100%-10rem))] flex-col items-start gap-2">
      {clockPending && (tool === 'deadzone' || !hasMaster) ? (
        <div
          className="pointer-events-auto flex items-center gap-2 rounded-lg bg-black/65 py-1 pr-1 pl-2.5 text-xs text-white ring-1 ring-violet-300/40 backdrop-blur-md"
          onPointerEnter={() => onPreviewClock(true)}
          onPointerLeave={() => onPreviewClock(false)}
          onFocus={() => onPreviewClock(true)}
          onBlur={() => onPreviewClock(false)}
          title="Cells that stayed the same while the camera moved during calibration, usually the clock. Matching already skips them."
        >
          <Clock className="size-3.5 text-violet-300" />
          On-screen clock: {clockCells} {clockCells === 1 ? 'cell' : 'cells'} in violet
          <Button size="xs" variant="secondary" onClick={onIgnoreClock}>
            Ignore the clock
          </Button>
        </div>
      ) : null}
      {text || saving ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg bg-black/65 px-2.5 py-1.5 text-xs text-white/90 ring-1 ring-white/10 backdrop-blur-md"
        >
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
          <span>{saving ? 'Saving…' : text}</span>
          {tool !== 'select' && !saving ? (
            <button
              type="button"
              className="pointer-events-auto rounded px-1 text-white/60 underline-offset-2 hover:text-white hover:underline"
              onClick={() => onSelectTool('select')}
            >
              Done <span className="sr-only">(Esc)</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Blend a saved sample over the live picture to see how far the view is from it. */
function OnionControl() {
  const { onion, setOnion, onionSample, setOnionSampleId, activeSamples } = useStudio();
  return (
    <div className="absolute top-3 left-3 z-10 hidden items-center gap-2 rounded-lg bg-black/60 py-1 pr-1 pl-2.5 text-xs text-white ring-1 ring-white/10 backdrop-blur-md md:flex">
      <Ghost className="size-3.5 text-white/70" aria-hidden />
      <span className="text-white/80">Compare</span>
      <Slider
        aria-label="Saved sample over the live picture"
        className="w-28"
        min={0}
        max={100}
        step={5}
        value={[Math.round(onion * 100)]}
        onValueChange={([value]) => setOnion((value ?? 0) / 100)}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              'max-w-36 truncate rounded-md px-2 py-1 text-white/90 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-ring',
            )}
          >
            {onionSample?.label ?? 'Sample'}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="bottom">
          <DropdownMenuLabel>Saved sample to compare</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={onionSample?.id} onValueChange={setOnionSampleId}>
            {activeSamples.map((sample) => {
              const Icon = sample.state ? lightingInfo(sample.state).icon : Ghost;
              return (
                <DropdownMenuRadioItem key={sample.id} value={sample.id}>
                  <Icon className="size-3.5" />
                  {sample.label}
                  {sample.is_master ? (
                    <span className="ml-auto text-xs text-muted-foreground">main</span>
                  ) : null}
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
