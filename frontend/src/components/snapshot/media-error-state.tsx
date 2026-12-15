import { CameraOff, RotateCw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

export interface MediaErrorStateProps {
  error: Error | null;
  /** When the next automatic attempt happens (ms since epoch). */
  nextAttemptAt?: number | null;
  onRetry?: () => void;
  retrying?: boolean;
  className?: string;
  /** Smaller text for tiles. */
  compact?: boolean;
}

/** Shown in place of a camera picture when none ever arrived. Dark, like the stage it replaces. */
export function MediaErrorState({
  error,
  nextAttemptAt,
  onRetry,
  retrying,
  className,
  compact,
}: MediaErrorStateProps) {
  const now = useNow(1000);
  const seconds = nextAttemptAt ? Math.max(0, Math.ceil((nextAttemptAt - now) / 1000)) : null;
  return (
    <div
      role="alert"
      className={cn(
        'flex size-full flex-col items-center justify-center gap-2 bg-stage p-4 text-center text-zinc-300',
        className,
      )}
    >
      <CameraOff className={cn('text-zinc-500', compact ? 'size-6' : 'size-8')} aria-hidden />
      <p className={cn('font-medium text-zinc-100', compact ? 'text-xs' : 'text-sm')}>
        No picture from the camera
      </p>
      {error ? (
        <p className={cn('line-clamp-3 max-w-md text-zinc-400', compact ? 'text-[11px]' : 'text-xs')}>
          {error.message}
        </p>
      ) : null}
      <div className="flex items-center gap-2 text-xs text-zinc-400">
        {retrying ? <span>Retrying…</span> : seconds !== null ? <span>Retrying in {seconds} s</span> : null}
        {onRetry ? (
          <Button
            size="sm"
            variant="secondary"
            className="h-7 px-2 text-xs"
            onClick={onRetry}
            disabled={retrying}
          >
            <RotateCw className="size-3.5" />
            Retry now
          </Button>
        ) : null}
      </div>
    </div>
  );
}
