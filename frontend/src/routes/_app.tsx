import { createFileRoute, redirect } from '@tanstack/react-router';

import { camerasQuery } from '@/api/queries/cameras';
import { healthQuery, sessionQuery } from '@/api/queries/session';
import { AppShell } from '@/components/layout/app-shell';

/** Every signed-in screen. Signed out: go to /login and come back here after. */
export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery());
    if (!session.signed_in) {
      throw redirect({
        to: '/login',
        search: { redirect: location.href === '/' ? undefined : location.href },
        replace: true,
      });
    }
  },
  loader: ({ context }) => {
    // The sidebar needs both on every page; start them without blocking the page.
    void context.queryClient.prefetchQuery(camerasQuery());
    void context.queryClient.prefetchQuery(healthQuery());
  },
  component: AppShell,
});
