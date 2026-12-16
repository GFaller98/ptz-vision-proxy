import { useEffect, useRef, useState, type RefObject } from 'react';

import { usePageVisible } from '@/lib/use-page-visible';

/**
 * Live video of a camera through the server's go2rtc relay (/api/cameras/{id}/live), played with Media Source
 * Extensions. go2rtc sends the camera's H.264 as fragmented MP4 without transcoding; the server only relays it.
 *
 * - idle: not asked for, the tab is hidden, or the browser has no MSE
 * - connecting: waiting for the first frame
 * - playing: video is on screen
 * - failed: the connection dropped or never started; it retries after RETRY_MS (callers show pictures meanwhile)
 */
export type LiveStatus = 'idle' | 'connecting' | 'playing' | 'failed';

/** The browser stops a player this far behind the newest frame and jumps ahead (live, not a recording). */
const MAX_LATENCY_S = 1.5;
/** Keep this much video behind the playhead; older data is removed so the buffer never fills up. */
const KEEP_BEHIND_S = 4;
/** No data for this long counts as a dropped stream. */
const STALL_MS = 10_000;
const RETRY_MS = [3_000, 10_000, 30_000];

/** H.264 profiles go2rtc may send for a substream, plus H.265. Only the ones this browser plays are offered. */
const CODECS = [
  'avc1.640029',
  'avc1.64002A',
  'avc1.640033',
  'avc1.42E01E',
  'avc1.42E029',
  'avc1.4D401F',
  'avc1.4D4029',
  'hvc1.1.6.L153.B0',
];

type MediaSourceClass = typeof MediaSource;

function mediaSourceClass(): MediaSourceClass | null {
  if (typeof window === 'undefined') return null;
  const managed = (window as unknown as { ManagedMediaSource?: MediaSourceClass }).ManagedMediaSource;
  return managed ?? window.MediaSource ?? null;
}

/** The browser can play live video at all (Media Source Extensions, or Safari's ManagedMediaSource). */
export function liveVideoSupported(): boolean {
  const source = mediaSourceClass();
  return Boolean(source && CODECS.some((codec) => source.isTypeSupported(`video/mp4; codecs="${codec}"`)));
}

function liveUrl(cameraId: string): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${window.location.host}/api/cameras/${encodeURIComponent(cameraId)}/live`;
}

/** Close codes from the server that retrying cannot fix: signed out, wrong origin, no live video. */
const FINAL_CLOSE_CODES = new Set([4401, 4403, 4404]);

export function useLiveVideo(
  videoRef: RefObject<HTMLVideoElement | null>,
  cameraId: string,
  enabled: boolean,
): LiveStatus {
  const visible = usePageVisible();
  const active = enabled && visible && liveVideoSupported();
  // A new attempt starts as "connecting": the status is stored per attempt, so no reset is needed.
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ attempt: number; status: LiveStatus }>({
    attempt: -1,
    status: 'idle',
  });
  const failures = useRef(0);

  useEffect(() => {
    const video = videoRef.current;
    const Source = mediaSourceClass();
    if (!active || !video || !Source) return;

    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    let objectUrl: string | null = null;
    let buffer: SourceBuffer | null = null;
    const queue: ArrayBuffer[] = [];

    const update = (next: LiveStatus) => {
      if (disposed) return;
      if (next === 'playing') failures.current = 0;
      setResult({ attempt, status: next });
    };
    const fail = (final = false) => {
      if (disposed) return;
      update('failed');
      cleanup();
      if (final) return;
      const delay = RETRY_MS[Math.min(failures.current, RETRY_MS.length - 1)];
      failures.current += 1;
      retryTimer = setTimeout(() => setAttempt((n) => n + 1), delay);
    };
    const watchStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => fail(), STALL_MS);
    };

    const socket = new WebSocket(liveUrl(cameraId));
    socket.binaryType = 'arraybuffer';

    const pump = () => {
      if (!buffer || buffer.updating) return;
      const next = queue.shift();
      if (next) {
        try {
          buffer.appendBuffer(next);
        } catch {
          fail(); // QuotaExceededError or a broken segment: start over
        }
        return;
      }
      // Nothing to append: stay close to the newest frame and drop what is far behind.
      const ranges = buffer.buffered;
      if (!ranges.length) return;
      const end = ranges.end(ranges.length - 1);
      if (end - video.currentTime > MAX_LATENCY_S) video.currentTime = end - 0.3;
      const start = ranges.start(0);
      if (video.currentTime - start > KEEP_BEHIND_S * 2)
        buffer.remove(start, video.currentTime - KEEP_BEHIND_S);
    };

    const open = (mime: string) => {
      const source = new Source();
      if ('ManagedMediaSource' in window) video.disableRemotePlayback = true;
      objectUrl = URL.createObjectURL(source);
      video.src = objectUrl;
      source.addEventListener(
        'sourceopen',
        () => {
          if (disposed) return;
          try {
            buffer = source.addSourceBuffer(mime);
            buffer.mode = 'segments';
            buffer.addEventListener('updateend', pump);
            pump();
          } catch {
            fail(true); // the browser cannot play this codec
          }
        },
        { once: true },
      );
    };

    socket.onopen = () => {
      const supported = CODECS.filter((codec) => Source.isTypeSupported(`video/mp4; codecs="${codec}"`));
      socket.send(JSON.stringify({ type: 'mse', value: supported.join(',') }));
      watchStall();
    };
    socket.onmessage = (event: MessageEvent<ArrayBuffer | string>) => {
      watchStall();
      if (typeof event.data === 'string') {
        try {
          const message = JSON.parse(event.data) as { type?: string; value?: string };
          if (message.type === 'mse' && message.value) open(message.value);
          else if (message.type === 'error') fail();
        } catch {
          // not JSON: ignore
        }
        return;
      }
      queue.push(event.data);
      if (queue.length > 60) queue.splice(0, queue.length - 60); // a hidden or slow player never piles up
      pump();
    };
    socket.onclose = (event) => fail(FINAL_CLOSE_CODES.has(event.code));
    socket.onerror = () => fail();

    const onPlaying = () => update('playing');
    const onCanPlay = () => void video.play().catch(() => {});
    video.addEventListener('playing', onPlaying);
    video.addEventListener('canplay', onCanPlay);

    function cleanup() {
      clearTimeout(stallTimer);
      socket.onclose = socket.onerror = socket.onmessage = socket.onopen = null;
      if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) socket.close();
      video?.removeEventListener('playing', onPlaying);
      video?.removeEventListener('canplay', onCanPlay);
      buffer?.removeEventListener('updateend', pump);
      buffer = null;
      queue.length = 0;
      if (objectUrl) {
        video?.removeAttribute('src');
        video?.load();
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    }

    return () => {
      cleanup();
      disposed = true;
      clearTimeout(retryTimer);
    };
    // attempt: a retry reconnects. eslint cannot see that videoRef.current is read on purpose here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, cameraId, attempt]);

  if (!active) return 'idle';
  return result.attempt === attempt ? result.status : 'connecting';
}
