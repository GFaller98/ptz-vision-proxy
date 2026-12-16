import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { jobQuery } from '@/api/queries/job';
import type { Job } from '@/api/types';

import { onJobFinished } from './job-events';

export interface UseJobOptions {
  /** Poll interval while no job runs: false on the dashboard, 2500 on camera and preset pages. */
  idlePollMs?: number | false;
  enabled?: boolean;
}

/** The camera's current or last job; polls every 700 ms while it runs. */
export function useJob(cameraId: string, { idlePollMs = false, enabled = true }: UseJobOptions = {}) {
  return useQuery({ ...jobQuery(cameraId, idlePollMs), enabled: enabled && Boolean(cameraId) });
}

export interface UseJobWatcherOptions extends UseJobOptions {
  /** Called once when a job of this camera stops running (done, failed or cancelled). */
  onFinished?: (job: Job) => void;
}

/**
 * useJob plus a callback when the job ends. The refresh after a job (camera, alignment, picture, presets,
 * activity, Frigate config) and the failure toast happen once in job-events.ts, not per component.
 */
export function useJobWatcher(cameraId: string, { onFinished, ...options }: UseJobWatcherOptions = {}) {
  const query = useJob(cameraId, options);
  const callback = useRef(onFinished);
  useEffect(() => {
    callback.current = onFinished;
  });
  useEffect(() => onJobFinished(cameraId, (job) => callback.current?.(job)), [cameraId]);
  return query;
}

export function isRunning(job: Job | null | undefined): job is Job {
  return job?.state === 'running';
}
