import { queryOptions } from '@tanstack/react-query';

import { apiFetch } from '../client';
import { qk } from '../keys';
import type { Job } from '../types';

/** Poll every 700 ms while a job runs. */
export const JOB_RUNNING_POLL_MS = 700;
/** Idle poll on camera and preset pages, so a job Frigate starts shows up quickly. */
export const JOB_IDLE_POLL_MS = 2_500;

/**
 * The camera's current or last job (null when none ran since the server started).
 * idlePollMs: false on the dashboard (the camera list notices new jobs), 2500 on camera and preset pages.
 */
export const jobQuery = (cameraId: string, idlePollMs: number | false = false) =>
  queryOptions({
    queryKey: qk.job(cameraId),
    queryFn: ({ signal }) =>
      apiFetch<Job | null>(`/api/cameras/${encodeURIComponent(cameraId)}/job`, { signal }),
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.state === 'running' ? JOB_RUNNING_POLL_MS : idlePollMs),
    refetchIntervalInBackground: false,
  });
