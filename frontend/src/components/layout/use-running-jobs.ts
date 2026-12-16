import { notifyManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { qk } from '@/api/keys';
import { camerasQuery } from '@/api/queries/cameras';
import type { Camera, Job } from '@/api/types';

/** Cameras with a running job, from the camera list and from job answers already in the cache. */
export function useRunningJobCameras(): { camera: Camera; job: Job }[] {
  const queryClient = useQueryClient();
  const { data: cameras } = useQuery(camerasQuery());
  // Re-render when any job answer changes; the snapshot is a cheap string.
  useSyncExternalStore(
    (listener) => queryClient.getQueryCache().subscribe(notifyManager.batchCalls(listener)),
    () =>
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['job'] })
        .map((q) => {
          const job = q.state.data as Job | null | undefined;
          // Progress is part of the key, so the pill's percentage moves with the job panel's.
          return `${String(q.queryKey[1])}:${job?.state ?? ''}:${job?.progress ?? ''}`;
        })
        .join(','),
  );
  const result: { camera: Camera; job: Job }[] = [];
  for (const camera of cameras ?? []) {
    const cached = queryClient.getQueryData<Job | null>(qk.job(camera.id));
    const job = cached !== undefined && cached !== null ? cached : camera.job;
    if (job?.state === 'running') result.push({ camera, job });
  }
  return result;
}
