import type { Camera } from '@/api/types';
import { useLocalStorage } from '@/lib/use-local-storage';

/**
 * How often dashboard tiles fetch a new picture. "auto" picks per camera: 5 s when the camera has a snapshot
 * URL (or is simulated), 10 s when the picture comes from RTSP. The server keeps an RTSP session open for 15 s
 * after the last frame, so 10 s keeps it warm; 30 s reconnects every time.
 *
 * "live" plays video for cameras whose snapshot URL is go2rtc's (Camera.live_preview) and works like "auto" for
 * the others. It is only offered when at least one camera has live video and the browser can play it.
 */
export type PictureRefresh = 'live' | 'auto' | '5s' | '10s' | '30s' | 'paused';

export const PICTURE_REFRESH_OPTIONS: readonly { value: PictureRefresh; label: string; hint?: string }[] = [
  { value: 'live', label: 'Live', hint: 'Video from go2rtc; other cameras as in Auto' },
  { value: 'auto', label: 'Auto', hint: '5 s with a snapshot URL, 10 s over RTSP' },
  { value: '5s', label: 'Every 5 s' },
  { value: '10s', label: 'Every 10 s' },
  { value: '30s', label: 'Every 30 s', hint: 'Reconnects to the camera each time; slower answers' },
  { value: 'paused', label: 'Paused', hint: 'Pictures stay as they are until you refresh one' },
];

const FIXED_MS: Record<'5s' | '10s' | '30s', number> = { '5s': 5_000, '10s': 10_000, '30s': 30_000 };

/** While a job moves the camera, its picture refreshes this often so the movement shows. */
export const MOVING_INTERVAL_MS = 3_000;
/** A tile with no picture yet keeps trying at this pace even when refresh is paused. */
export const MISSING_PICTURE_RETRY_MS = 10_000;
/** Upper bound for the gap between two tiles' first requests. */
export const MAX_STAGGER_MS = 600;

/** Tile pictures: 960 px on high-density screens, 640 px otherwise. */
export const TILE_PICTURE_WIDTH = typeof window !== 'undefined' && window.devicePixelRatio > 1 ? 960 : 640;

const STORAGE_KEY = 'ptz.pictureRefresh';

function isPictureRefresh(value: unknown): value is PictureRefresh {
  return PICTURE_REFRESH_OPTIONS.some((option) => option.value === value);
}

export function usePictureRefresh() {
  return useLocalStorage<PictureRefresh>(STORAGE_KEY, 'auto', (value) =>
    isPictureRefresh(value) ? value : undefined,
  );
}

/** Tiles play live video: "live" is chosen and the camera streams through go2rtc. */
export function showsLiveVideo(
  camera: Pick<Camera, 'live_preview' | 'enabled'>,
  refresh: PictureRefresh,
): boolean {
  return refresh === 'live' && camera.enabled && camera.live_preview;
}

/**
 * The refresh the dashboard uses: "live" falls back to "auto" when no camera has live video or the browser
 * cannot play it (the choice stays stored for when one does).
 */
export function effectiveRefresh(refresh: PictureRefresh, liveAvailable: boolean): PictureRefresh {
  return refresh === 'live' && !liveAvailable ? 'auto' : refresh;
}

/** The camera's picture comes from a snapshot URL (or the simulator), which answers fast. */
export function hasFastPicture(camera: Pick<Camera, 'driver' | 'snapshot_url'>): boolean {
  return camera.driver === 'simulation' || camera.snapshot_url.trim() !== '';
}

/** Cameras that only have an RTSP stream: a go2rtc snapshot URL would make their pictures faster. */
export function needsSnapshotUrlHint(
  camera: Pick<Camera, 'driver' | 'snapshot_url' | 'stream_url'>,
): boolean {
  return !hasFastPicture(camera) && camera.stream_url.trim() !== '';
}

/** Poll interval for one tile's picture; false when paused. */
export function pictureInterval(
  camera: Pick<Camera, 'driver' | 'snapshot_url'>,
  refresh: PictureRefresh,
  moving: boolean,
): number | false {
  if (refresh === 'paused') return false;
  if (moving) return MOVING_INTERVAL_MS;
  if (refresh === 'auto' || refresh === 'live') return hasFastPicture(camera) ? 5_000 : 10_000;
  return FIXED_MS[refresh];
}

/**
 * Delay before tile `index` sends its first request, so N tiles do not hit the server at once:
 * index x min(600 ms, interval / N). Paused refresh uses the 600 ms cap.
 */
export function staggerDelay(index: number, intervalMs: number | false, count: number): number {
  if (index <= 0) return 0;
  const spread = intervalMs === false ? MAX_STAGGER_MS : intervalMs / Math.max(1, count);
  return Math.round(index * Math.min(MAX_STAGGER_MS, spread));
}
