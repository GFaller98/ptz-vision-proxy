import { createRouter } from '@tanstack/react-router';

import { createAuthRedirect } from './api/auth-redirect';
import { queryClient, setAuthErrorHandler } from './api/query-client';
import { installJobWatcher } from './components/job/job-events';
import type { Crumb } from './components/layout/breadcrumbs';
import { RouteError, RoutePending } from './components/route-states';
import { rewriteLegacyHash } from './lib/legacy-hash';
import { routeTree } from './routeTree.gen';

// Old bookmarks (#/camera/<id>, #/preset/<id>, #/add) become real paths before the router reads the URL.
rewriteLegacyHash();

export const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: 'intent',
  // Loaders read through the query cache, which decides freshness.
  defaultPreloadStaleTime: 0,
  defaultErrorComponent: RouteError,
  defaultPendingComponent: RoutePending,
  scrollRestoration: true,
});

const authRedirect = createAuthRedirect({
  queryClient,
  currentHref: () => router.state.location.href,
  goToLogin: (redirect) => void router.navigate({ to: '/login', search: { redirect }, replace: true }),
});
setAuthErrorHandler(authRedirect);
installJobWatcher(queryClient);

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
  interface StaticDataRouteOption {
    /** Breadcrumb(s) for this route; see components/layout/breadcrumbs.tsx. */
    crumb?: Crumb | Crumb[];
  }
}
