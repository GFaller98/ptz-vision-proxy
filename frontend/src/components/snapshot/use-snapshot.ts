import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import {
  lastSnapshotQuery,
  snapshotInterval,
  snapshotQuery,
  type KeptPictureSource,
} from '@/api/queries/snapshot';
import type { LiveLighting } from '@/api/types';

export interface UseSnapshotOptions {
  /** Poll interval in ms; false: fetch once and stop. */
  intervalMs: number | false;
  enabled?: boolean;
  /** Show the server's kept picture until the first live one arrives (default true). */
  kept?: boolean;
}

export interface DisplayedPicture {
  /** Object URL of a picture that decoded fine. */
  url: string;
  /** When it arrived (live) or was taken (kept). */
  at: number;
  width: number;
  height: number;
  lighting?: LiveLighting;
}

export interface KeptPicture extends DisplayedPicture {
  source: KeptPictureSource;
}

export interface SnapshotState {
  /** The live picture on screen: the newest one that decoded. Never cleared by a failed poll. */
  picture: DisplayedPicture | null;
  /** Before the first live picture: the last one the server kept, or the preset's saved view. */
  kept: KeptPicture | null;
  /** Last fetch or decode error, cleared by the next good picture. */
  error: Error | null;
  /** True until the first live picture is on screen and nothing failed yet. */
  loading: boolean;
  /** A poll is in flight (the old picture stays up). */
  fetching: boolean;
  /** When the next automatic attempt happens (ms since epoch), if any. */
  nextAttemptAt: number | null;
  refetch: () => void;
}

class DecodeError extends Error {
  constructor() {
    super('The camera sent a picture that could not be decoded');
    this.name = 'DecodeError';
  }
}

interface PictureData {
  blob: Blob;
  at: number;
  lighting?: LiveLighting;
}

/**
 * Turns each new Blob into an object URL that is decoded off screen (new Image() + decode()) and only then
 * swapped in, so a corrupt JPEG counts as an error and the previous picture stays. Object URLs are revoked
 * when replaced and on unmount.
 */
export function useDecodedPicture(data: PictureData | undefined) {
  const [picture, setPicture] = useState<DisplayedPicture | null>(null);
  const [decodeError, setDecodeError] = useState<Error | null>(null);
  const pictureRef = useRef<DisplayedPicture | null>(null);

  useEffect(() => {
    if (!data) return;
    let cancelled = false;
    const url = URL.createObjectURL(data.blob);
    const image = new Image();
    image.src = url;
    image
      .decode()
      .then(() => {
        if (cancelled) return;
        const previous = pictureRef.current;
        const next: DisplayedPicture = {
          url,
          at: data.at,
          width: image.naturalWidth,
          height: image.naturalHeight,
          lighting: data.lighting,
        };
        pictureRef.current = next;
        setPicture(next);
        setDecodeError(null);
        if (previous) URL.revokeObjectURL(previous.url);
      })
      .catch(() => {
        URL.revokeObjectURL(url);
        if (!cancelled) setDecodeError(new DecodeError());
      });
    return () => {
      cancelled = true;
      if (pictureRef.current?.url !== url) URL.revokeObjectURL(url);
    };
  }, [data]);

  // Revoke the picture on screen when the component goes away.
  useEffect(
    () => () => {
      if (pictureRef.current) URL.revokeObjectURL(pictureRef.current.url);
      pictureRef.current = null;
    },
    [],
  );

  return { picture, decodeError };
}

/**
 * Live picture of a camera, polled. Until the first live picture decodes, the server's kept picture (the
 * last live one it saw, or the preset's saved view) stands in, so a page load never starts blank. The kept
 * picture is only requested while there is no live one.
 */
export function useSnapshot(
  cameraId: string,
  width: number,
  { intervalMs, enabled = true, kept: wantKept = true }: UseSnapshotOptions,
) {
  const query = useQuery({
    ...snapshotQuery(cameraId, width),
    enabled,
    refetchInterval: (q) => snapshotInterval(intervalMs, q.state.status === 'error'),
    refetchIntervalInBackground: false,
  });
  const { picture, decodeError } = useDecodedPicture(query.data);

  const keptQuery = useQuery({ ...lastSnapshotQuery(cameraId, width), enabled: wantKept && !picture });
  const { picture: keptPicture } = useDecodedPicture(picture ? undefined : keptQuery.data);
  const kept: KeptPicture | null =
    !picture && keptPicture && keptQuery.data ? { ...keptPicture, source: keptQuery.data.source } : null;

  const failedAt = query.isError ? query.errorUpdatedAt : null;
  const fetchError = query.isError ? query.error : null;
  const error = fetchError ?? decodeError;
  const base = snapshotInterval(intervalMs, Boolean(fetchError));
  const lastAttempt = Math.max(query.dataUpdatedAt, failedAt ?? 0);
  const nextAttemptAt = enabled && base !== false && lastAttempt > 0 ? lastAttempt + base : null;

  const state: SnapshotState = {
    picture,
    kept,
    error,
    loading: !picture && !error,
    fetching: query.isFetching,
    nextAttemptAt,
    refetch: () => void query.refetch(),
  };
  return state;
}
