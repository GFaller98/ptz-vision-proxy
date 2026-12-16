import { Link, useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { SearchX } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { EmptyState } from './empty-state';
import { ErrorState } from './error-state';
import { PageContainer } from './page-container';

/** Route-level "not found" (unknown URL, deleted camera or preset). */
export function NotFound({ title, description }: { title: string; description?: string }) {
  return (
    <PageContainer className="max-w-2xl pt-16">
      <EmptyState
        icon={SearchX}
        title={title}
        description={description ?? 'It may have been deleted, or the link is wrong.'}
        actions={
          <Button asChild>
            <Link to="/">Back to cameras</Link>
          </Button>
        }
      />
    </PageContainer>
  );
}

/** Route-level error: a loader failed. Retry re-runs the loaders. */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <PageContainer className="max-w-2xl pt-16">
      <ErrorState
        error={error}
        title="This page could not load"
        onRetry={() => {
          reset();
          void router.invalidate();
        }}
      />
    </PageContainer>
  );
}

/** Shown when a route's loader takes longer than a second. */
export function RoutePending() {
  return (
    <PageContainer aria-busy="true">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="aspect-video w-full max-w-4xl" />
    </PageContainer>
  );
}
