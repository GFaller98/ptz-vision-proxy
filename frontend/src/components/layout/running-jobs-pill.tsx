import { Link } from '@tanstack/react-router';
import { Loader2 } from 'lucide-react';

import { plural } from '@/lib/format';

import { JOB_LABEL } from '../job/job-events';
import { useRunningJobCameras } from './use-running-jobs';

/** "Front: calibrating 42%" or "2 cameras moving", linking to them. Hidden when nothing runs. */
export function RunningJobsPill() {
  const running = useRunningJobCameras();
  if (running.length === 0) return null;
  const className =
    'inline-flex h-7 items-center gap-1.5 rounded-full bg-info-bg px-2.5 text-xs font-medium text-info-ink transition-colors hover:bg-info-bg/80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';
  const first = running[0];
  if (running.length === 1 && first) {
    return (
      <Link to="/cameras/$cameraId" params={{ cameraId: first.camera.id }} className={className}>
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        <span className="max-w-40 truncate">{first.camera.name}</span>
        <span className="text-info-ink/80">
          {JOB_LABEL[first.job.kind].running.toLowerCase()}{' '}
          <span className="tabular">{Math.round(first.job.progress * 100)}%</span>
        </span>
      </Link>
    );
  }
  return (
    <Link to="/" search={{ filter: 'moving' }} className={className}>
      <Loader2 className="size-3.5 animate-spin" aria-hidden />
      {plural(running.length, 'camera')} moving
    </Link>
  );
}
