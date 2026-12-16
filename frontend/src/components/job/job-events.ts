import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { qk } from '@/api/keys';
import type { Camera, Job } from '@/api/types';

/**
 * Watches every ['job', cameraId] answer in the query cache. When a job stops running it refreshes what the
 * job changed and tells the user, exactly once per job, however many components poll that job.
 */
type FinishedListener = (job: Job) => void;

const lastState = new Map<string, Job['state']>();
const handledJobs = new Set<string>();
const finishedListeners = new Map<string, Set<FinishedListener>>();

export const JOB_LABEL: Record<Job['kind'], { running: string; done: string; noun: string }> = {
  align: { running: 'Aligning', done: 'Aligned', noun: 'Alignment' },
  calibrate: { running: 'Calibrating', done: 'Calibrated', noun: 'Calibration' },
};

function cameraName(queryClient: QueryClient, cameraId: string): string {
  const detail = queryClient.getQueryData<Camera>(qk.cameras.detail(cameraId));
  const fromList = queryClient.getQueryData<Camera[]>(qk.cameras.list)?.find((c) => c.id === cameraId);
  return detail?.name ?? fromList?.name ?? 'Camera';
}

/** A finished job stays visible for this long, as before. */
export const JOB_LINGER_MS = 5 * 60_000;

/** Whether a job panel shows this job now: while it runs and for JOB_LINGER_MS after it ends. */
export function jobVisible(job: Job | null | undefined, now: number): job is Job {
  if (!job) return false;
  if (job.state === 'running') return true;
  if (!job.finished_at) return false;
  return now - new Date(job.finished_at).getTime() < JOB_LINGER_MS;
}

export function onJobFinished(cameraId: string, listener: FinishedListener): () => void {
  let set = finishedListeners.get(cameraId);
  if (!set) {
    set = new Set();
    finishedListeners.set(cameraId, set);
  }
  set.add(listener);
  return () => set.delete(listener);
}

/** What a finished job changed, refetched or marked stale. Exported for tests. */
export function invalidateAfterJob(queryClient: QueryClient, cameraId: string): void {
  void queryClient.invalidateQueries({ queryKey: qk.cameras.all });
  void queryClient.invalidateQueries({ queryKey: qk.alignment(cameraId) });
  void queryClient.invalidateQueries({ queryKey: qk.snapshots(cameraId) });
  void queryClient.invalidateQueries({ queryKey: qk.presetsAll });
  void queryClient.invalidateQueries({ queryKey: qk.eventsAll });
  void queryClient.invalidateQueries({ queryKey: qk.frigate(cameraId) });
}

function finished(queryClient: QueryClient, cameraId: string, job: Job): void {
  if (handledJobs.has(job.id)) return;
  handledJobs.add(job.id);
  invalidateAfterJob(queryClient, cameraId);
  const name = cameraName(queryClient, cameraId);
  if (job.state === 'failed') toast.error(`${name}: ${job.message}`);
  else if (job.state === 'done' && job.kind === 'calibrate') toast.success(`${name}: ${job.message}`);
  finishedListeners.get(cameraId)?.forEach((listener) => listener(job));
}

/** Call once with the app's QueryClient (src/router.tsx). Returns an unsubscribe function. */
export function installJobWatcher(queryClient: QueryClient): () => void {
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    const key = event.query.queryKey;
    if (key[0] !== 'job' || typeof key[1] !== 'string') return;
    const cameraId = key[1];
    const job = event.query.state.data as Job | null | undefined;
    const previous = lastState.get(cameraId);
    if (!job) {
      lastState.delete(cameraId);
      return;
    }
    lastState.set(cameraId, job.state);
    if (previous === 'running' && job.state !== 'running') finished(queryClient, cameraId, job);
  });
}

/** Test helper. */
export function resetJobWatcherForTests(): void {
  lastState.clear();
  handledJobs.clear();
  finishedListeners.clear();
}
