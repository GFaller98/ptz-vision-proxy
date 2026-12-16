import { AlertCircle, RotateCw } from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/api/client';
import { cn } from '@/lib/utils';

export interface ErrorStateProps {
  error: unknown;
  /** Shown as the heading. */
  title?: string;
  onRetry?: () => void;
  retrying?: boolean;
  className?: string;
}

/** A failed read, inline where the data would be. Queries never toast; they render this. */
export function ErrorState({
  error,
  title = 'Could not load this',
  onRetry,
  retrying,
  className,
}: ErrorStateProps) {
  return (
    <Alert variant="destructive" className={cn('items-start', className)}>
      <AlertCircle />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{errorMessage(error)}</p>
        {onRetry ? (
          <Button variant="outline" size="sm" className="mt-2" onClick={onRetry} disabled={retrying}>
            <RotateCw className={cn('size-3.5', retrying && 'animate-spin')} />
            Try again
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
