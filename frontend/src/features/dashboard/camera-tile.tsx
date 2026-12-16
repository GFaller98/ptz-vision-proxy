import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  ArrowUpRight,
  ImageIcon,
  Layers,
  MoreHorizontal,
  PowerOff,
  RefreshCw,
  ScanSearch,
  Settings,
  Square,
} from 'lucide-react';
import { useEffect, useState, type MouseEvent } from 'react';

import { qk } from '@/api/keys';
import { useCancelJob } from '@/api/mutations/jobs';
import { alignmentQuery, jobQuery } from '@/api/queries';
import type { Camera } from '@/api/types';
import { JobOverlay } from '@/components/job/job-overlay';
import { SnapshotImage } from '@/components/snapshot/snapshot-image';
import { StatusDot } from '@/components/status-dot';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cameraTone, TONE_META } from '@/lib/tone';
import { useInView } from '@/lib/use-in-view';
import { cn } from '@/lib/utils';

import { AlignmentFreshness, AlignmentReadout } from './alignment-readout';
import { alignmentSignal, hasSavedViews, latestJob } from './camera-status';
import { DriverBadge } from './driver-badge';
import {
  MISSING_PICTURE_RETRY_MS,
  TILE_PICTURE_WIDTH,
  pictureInterval,
  showsLiveVideo,
  staggerDelay,
  type PictureRefresh,
} from './picture-refresh';
import { SnapshotUrlHint, TileMeta } from './tile-meta';

/**
 * true once `delayMs` passed while `enabled`, and true from then on. Staggers each tile's first request; a
 * tile that scrolls away and back, or whose delay changes later, does not wait again.
 */
function useStartAfter(delayMs: number, enabled: boolean): boolean {
  const [started, setStarted] = useState(delayMs <= 0);
  useEffect(() => {
    if (started || !enabled) return;
    const timer = setTimeout(() => setStarted(true), Math.max(0, delayMs));
    return () => clearTimeout(timer);
  }, [started, enabled, delayMs]);
  return started;
}

/** The first preset Compare should open: the one the last check was about, else any with a saved view. */
function comparePresetId(camera: Camera, alignmentPresetId: string | undefined): string | undefined {
  return alignmentPresetId ?? camera.presets?.find((preset) => preset.references > 0)?.id;
}

export interface CameraTileProps {
  camera: Camera;
  /** Position in the grid, for staggering the first requests. */
  index: number;
  count: number;
  refresh: PictureRefresh;
  /** The Compare dialog is open for this camera: its own alignment check pauses. */
  comparing: boolean;
  onCompare: (cameraId: string, presetId: string) => void;
}

/**
 * One camera on the dashboard: live picture, how far off it is, and the next useful action.
 *
 * Requests: the picture and the alignment check start after a stagger delay, run only while the tile is on
 * screen (cached results stay), and stop in hidden tabs. A tile with no picture yet keeps retrying even when
 * refresh is paused. Alignment is skipped for cameras without a saved view, while a job moves the camera and
 * while Compare is open for it.
 */
export function CameraTile({ camera, index, count, refresh, comparing, onCompare }: CameraTileProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [ref, inView] = useInView<HTMLElement>({ rootMargin: '200px' });

  const { data: polledJob } = useQuery({ ...jobQuery(camera.id), enabled: false });
  const job = latestJob(camera.job, polledJob);
  const moving = job?.state === 'running';

  const [hasPicture, setHasPicture] = useState(false);
  const base = pictureInterval(camera, refresh, moving);
  const intervalMs = base === false && !hasPicture ? MISSING_PICTURE_RETRY_MS : base;
  const started = useStartAfter(
    staggerDelay(index, pictureInterval(camera, refresh, false), count),
    inView && camera.enabled,
  );
  const live = camera.enabled && inView && started;

  const savedViews = hasSavedViews(camera);
  const alignment = useQuery({
    ...alignmentQuery(camera.id),
    enabled: live && savedViews && !moving && !comparing,
  });
  const busy = alignment.data?.state === 'busy';
  const tone = cameraTone(camera, alignmentSignal(camera, alignment), job);

  const alignmentPresetId =
    alignment.data && 'preset_id' in alignment.data ? alignment.data.preset_id : undefined;
  const presetForCompare = comparePresetId(camera, alignmentPresetId);

  const refreshPicture = () =>
    void queryClient.refetchQueries({ queryKey: qk.snapshots(camera.id), type: 'active' });
  const checkNow = () => {
    refreshPicture();
    if (camera.enabled && savedViews && !moving) void alignment.refetch();
  };

  // The whole tile opens the camera. The name link is the keyboard way in; buttons and menus keep their clicks.
  const openFromTile = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (!event.currentTarget.contains(target)) return; // a click inside a portal (menu)
    if (target.closest('a, button, input, [role="menuitem"], [role="slider"]')) return;
    if (window.getSelection()?.toString()) return;
    void navigate({ to: '/cameras/$cameraId', params: { cameraId: camera.id } });
  };

  return (
    // The whole tile is a mouse shortcut to the camera page; keyboard users have the name link inside.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <article
      ref={ref}
      aria-label={camera.name}
      data-tone={tone}
      onClick={openFromTile}
      className={cn(
        'group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs transition-shadow hover:shadow-md',
        'has-[h2_a:focus-visible]:ring-2 has-[h2_a:focus-visible]:ring-ring',
        !camera.enabled && 'opacity-70',
      )}
    >
      <div className={cn('relative aspect-video bg-stage', !camera.enabled && 'grayscale')}>
        {camera.enabled ? (
          <SnapshotImage
            cameraId={camera.id}
            width={TILE_PICTURE_WIDTH}
            intervalMs={intervalMs}
            enabled={live}
            compact
            live={showsLiveVideo(camera, refresh)}
            alt={`${camera.name}, live picture`}
            onState={(state) => setHasPicture(state.picture !== null)}
          />
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-2 text-zinc-400">
            <PowerOff className="size-6" aria-hidden />
            <span className="text-xs">Turned off</span>
          </div>
        )}
        {camera.enabled && (moving || busy) ? (
          <JobOverlay cameraId={camera.id} className="absolute inset-x-0 bottom-0" />
        ) : (
          // Bottom left: cameras burn their clock into the top left corner. The job bar takes this place.
          <div className="pointer-events-none absolute bottom-2 left-2 flex max-w-[60%] flex-wrap-reverse gap-1.5 *:pointer-events-auto">
            <DriverBadge camera={camera} />
            <SnapshotUrlHint camera={camera} />
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-center gap-2">
          <StatusDot tone={tone} label={`Status: ${TONE_META[tone].label}`} />
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
            <Link
              to="/cameras/$cameraId"
              params={{ cameraId: camera.id }}
              className="outline-none hover:underline focus-visible:underline"
            >
              {camera.name}
            </Link>
          </h2>
          {!camera.enabled ? <Badge variant="secondary">Disabled</Badge> : null}
          {camera.enabled && savedViews && !moving && !busy ? (
            <AlignmentFreshness updatedAt={alignment.dataUpdatedAt} fetching={alignment.isFetching} />
          ) : null}
          <TileMenu
            camera={camera}
            moving={moving}
            canCheck={camera.enabled && savedViews && !moving}
            presetForCompare={presetForCompare}
            onCheckNow={checkNow}
            onRefreshPicture={refreshPicture}
            onCompare={(presetId) => onCompare(camera.id, presetId)}
          />
        </div>

        <AlignmentReadout
          camera={camera}
          alignment={alignment.data}
          error={alignment.isError ? alignment.error : null}
          fetching={alignment.isFetching}
          job={job}
          onCompare={(presetId) => onCompare(camera.id, presetId)}
          onCheckAgain={checkNow}
        />
      </div>

      <footer className="border-t px-4 py-2.5">
        <TileMeta camera={camera} />
      </footer>
    </article>
  );
}

function TileMenu({
  camera,
  moving,
  canCheck,
  presetForCompare,
  onCheckNow,
  onRefreshPicture,
  onCompare,
}: {
  camera: Camera;
  moving: boolean;
  canCheck: boolean;
  presetForCompare: string | undefined;
  onCheckNow: () => void;
  onRefreshPicture: () => void;
  onCompare: (presetId: string) => void;
}) {
  const cancel = useCancelJob(camera.id);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="-mr-2 size-7"
          aria-label={`Actions for ${camera.name}`}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem disabled={!canCheck} onSelect={onCheckNow}>
          <ScanSearch />
          Check alignment now
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!camera.enabled} onSelect={onRefreshPicture}>
          <RefreshCw />
          Refresh picture
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!presetForCompare || !camera.enabled}
          onSelect={() => presetForCompare && onCompare(presetForCompare)}
        >
          <Layers />
          Compare…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/cameras/$cameraId" params={{ cameraId: camera.id }}>
            <ArrowUpRight />
            Open camera
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/cameras/$cameraId/settings" params={{ cameraId: camera.id }}>
            <Settings />
            Settings
          </Link>
        </DropdownMenuItem>
        {moving ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              disabled={cancel.isPending}
              onSelect={() => cancel.mutate()}
            >
              <Square className="fill-current" />
              Stop job
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Placeholder tiles while the camera list loads. */
export function TileSkeleton() {
  return (
    <div className="flex flex-col overflow-hidden rounded-xl border bg-card" aria-hidden>
      <div className="flex aspect-video items-center justify-center bg-muted">
        <ImageIcon className="size-6 text-muted-foreground/40" />
      </div>
      <div className="flex flex-col gap-3 p-4">
        <div className="h-4 w-32 animate-pulse rounded bg-muted" />
        <div className="h-7 w-24 animate-pulse rounded bg-muted" />
        <div className="h-1.5 w-full animate-pulse rounded bg-muted" />
        <div className="h-3 w-44 animate-pulse rounded bg-muted" />
      </div>
      <div className="border-t px-4 py-3">
        <div className="h-3 w-56 animate-pulse rounded bg-muted" />
      </div>
    </div>
  );
}
