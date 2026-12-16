import { notifyManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { camerasQuery } from '@/api/queries/cameras';
import type { Job } from '@/api/types';

import { useJob } from './use-job-watcher';

function JobPoller({ cameraId }: { cameraId: string }) {
  useJob(cameraId);
  return null;
}

/** Camera ids whose ['job', id] cache entry says "running" (seeded by a mutation, or polled). */
function useCachedRunningJobs(): string {
  const queryClient = useQueryClient();
  return useSyncExternalStore(
    // batchCalls defers the notification out of the render that created a query (as useIsFetching does);
    // a direct listener set state in JobWatchers while another component rendered.
    (listener) => queryClient.getQueryCache().subscribe(notifyManager.batchCalls(listener)),
    () =>
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['job'] })
        .filter((query) => (query.state.data as Job | null | undefined)?.state === 'running')
        .map((query) => String(query.queryKey[1]))
        .sort()
        .join(','),
  );
}

/**
 * Mounted once by the app shell. Keeps a fast job poll alive for every camera with a running job, on any
 * page, so the end of a job is noticed (and the page refreshed) even when no job panel is on screen. Jobs
 * that Frigate starts show up through camera.job in the camera list.
 */
export function JobWatchers() {
  const { data: cameras } = useQuery(camerasQuery());
  const cached = useCachedRunningJobs();
  const ids = new Set(cached ? cached.split(',') : []);
  for (const camera of cameras ?? []) if (camera.job?.state === 'running') ids.add(camera.id);
  return (
    <>
      {[...ids].map((id) => (
        <JobPoller key={id} cameraId={id} />
      ))}
    </>
  );
}
