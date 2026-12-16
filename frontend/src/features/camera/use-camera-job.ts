import { JOB_IDLE_POLL_MS } from '@/api/queries/job';
import { useJob } from '@/components/job/use-job-watcher';

/**
 * The camera's job on camera pages: polls every 2.5 s when idle (so a job Frigate starts shows up) and every
 * 700 ms while one runs. Every caller shares one query.
 */
export function useCameraJob(cameraId: string) {
  const { data: job } = useJob(cameraId, { idlePollMs: JOB_IDLE_POLL_MS });
  return { job: job ?? null, running: job?.state === 'running' };
}
