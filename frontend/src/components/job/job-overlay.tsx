import { Square } from 'lucide-react';

import { useCancelJob } from '@/api/mutations/jobs';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';

import { JOB_LABEL } from './job-events';
import { useJob } from './use-job-watcher';

export interface JobOverlayProps {
  cameraId: string;
  className?: string;
  /** Poll while idle; leave false on the dashboard (the camera list notices new jobs). */
  idlePollMs?: number | false;
}

/**
 * Compact job readout over a picture ("Calibrating 42%", progress, message, Stop). Renders only while a job
 * runs. Position it from the parent (e.g. absolute inset-x-0 bottom-0).
 */
export function JobOverlay({ cameraId, className, idlePollMs = false }: JobOverlayProps) {
  const { data: job } = useJob(cameraId, { idlePollMs });
  const cancel = useCancelJob(cameraId);
  if (job?.state !== 'running') return null;
  const percent = Math.round(job.progress * 100);

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn('bg-black/70 px-3 py-2 text-white backdrop-blur-sm', className)}
    >
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium">
          {JOB_LABEL[job.kind].running} <span className="tabular">{percent}%</span>
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-white/70">{job.message}</span>
        <Button
          size="sm"
          variant="secondary"
          className="h-6 px-2 text-xs"
          onClick={(event) => {
            event.stopPropagation();
            cancel.mutate();
          }}
          disabled={cancel.isPending}
        >
          <Square className="size-3 fill-current" />
          Stop
        </Button>
      </div>
      <Progress value={percent} className="mt-1.5 h-1 bg-white/20" aria-label="Progress" />
    </div>
  );
}
