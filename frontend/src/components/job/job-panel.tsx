import { ChevronDown, CircleCheck, CircleSlash, CircleX, Loader2, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { JOB_IDLE_POLL_MS } from '@/api/queries/job';
import { useCancelJob } from '@/api/mutations/jobs';
import type { Job } from '@/api/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ago, clockTime } from '@/lib/format';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

import { JOB_LABEL, jobVisible } from './job-events';
import { useJob } from './use-job-watcher';

const STATE_BADGE: Record<Job['state'], { label: string; className: string; icon: typeof Loader2 }> = {
  running: { label: 'Running', className: 'bg-info-bg text-info-ink', icon: Loader2 },
  done: { label: 'Done', className: 'bg-success-bg text-success-ink', icon: CircleCheck },
  failed: { label: 'Failed', className: 'bg-danger-bg text-danger-ink', icon: CircleX },
  cancelled: { label: 'Stopped', className: 'bg-muted text-muted-foreground', icon: CircleSlash },
};

export function JobStateBadge({ state }: { state: Job['state'] }) {
  const meta = STATE_BADGE[state];
  const Icon = meta.icon;
  return (
    <Badge variant="secondary" className={cn('gap-1 border-transparent', meta.className)}>
      <Icon className={cn('size-3', state === 'running' && 'animate-spin')} aria-hidden />
      {meta.label}
    </Badge>
  );
}

function JobLog({ job }: { job: Job }) {
  const viewport = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const count = job.log.length;

  // Follow new lines only while the user is at the bottom; scrolling up to read stops the follow.
  useEffect(() => {
    const node = viewport.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]');
    if (node && stick.current) node.scrollTop = node.scrollHeight;
  }, [count]);

  return (
    <div
      ref={viewport}
      onScrollCapture={(event) => {
        const node = event.target as HTMLElement;
        stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
      }}
    >
      <ScrollArea className="h-48 rounded-md border bg-muted/40">
        <ol className="space-y-0.5 p-2 font-mono text-xs">
          {job.log.map((line, index) => (
            <li
              key={`${line.t}-${index}`}
              className={cn(
                'flex gap-2',
                line.level === 'warning' && 'text-warning-ink',
                line.level === 'error' && 'text-danger-ink',
              )}
            >
              <span className="tabular shrink-0 text-muted-foreground">{clockTime(line.t)}</span>
              <span className="min-w-0 break-words">{line.text}</span>
            </li>
          ))}
        </ol>
      </ScrollArea>
    </div>
  );
}

export interface JobPanelProps {
  cameraId: string;
  className?: string;
}

/**
 * The camera's job: title, state, Stop, progress, message and the log. Shown while the job runs and for
 * 5 minutes after it ends; renders nothing otherwise. Polls 700 ms while running, 2.5 s when idle.
 */
export function JobPanel({ cameraId, className }: JobPanelProps) {
  const { data: job } = useJob(cameraId, { idlePollMs: JOB_IDLE_POLL_MS });
  const cancel = useCancelJob(cameraId);
  const now = useNow(5000);
  const [logOpen, setLogOpen] = useState(false);

  if (!jobVisible(job, now)) return null;
  const running = job.state === 'running';
  const label = JOB_LABEL[job.kind];

  return (
    <section
      aria-label={`${label.noun} job`}
      className={cn('rounded-lg border bg-card p-4 text-card-foreground shadow-xs', className)}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{running ? label.running : label.noun}</h3>
            <JobStateBadge state={job.state} />
            {!running && job.finished_at ? (
              <span className="text-xs text-muted-foreground">{ago(job.finished_at, now)}</span>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground" aria-live="polite">
            {job.message}
          </p>
        </div>
        {running ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => cancel.mutate()}
            disabled={cancel.isPending}
            aria-label="Stop the job"
          >
            <Square className="size-3.5 fill-current" />
            Stop
          </Button>
        ) : null}
      </div>
      {running ? (
        <Progress value={Math.round(job.progress * 100)} className="mt-3 h-1.5" aria-label="Progress" />
      ) : null}
      {job.log.length > 0 ? (
        <Collapsible open={logOpen} onOpenChange={setLogOpen} className="mt-3">
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="-ml-2 h-7 px-2 text-xs text-muted-foreground">
              <ChevronDown className={cn('size-3.5 transition-transform', logOpen && 'rotate-180')} />
              {logOpen ? 'Hide details' : `Details (${job.log.length})`}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2">
            <JobLog job={job} />
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </section>
  );
}
