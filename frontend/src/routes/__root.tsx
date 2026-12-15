import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';

import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { NotFound } from '@/components/route-states';

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Root,
  notFoundComponent: () => <NotFound title="Page not found" />,
});

function Root() {
  return (
    <TooltipProvider delayDuration={300}>
      <Outlet />
      <Toaster richColors position="bottom-right" closeButton />
    </TooltipProvider>
  );
}
