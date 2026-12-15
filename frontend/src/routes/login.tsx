import { createFileRoute, redirect } from '@tanstack/react-router';
import { z } from 'zod';

import { safeRedirect } from '@/api/auth-redirect';
import { sessionQuery } from '@/api/queries/session';
import { LoginPage } from '@/features/auth/login-page';

const search = z.object({
  redirect: z.string().optional().catch(undefined),
  error: z.coerce.number().pipe(z.literal(1)).optional().catch(undefined),
});

export const Route = createFileRoute('/login')({
  validateSearch: search,
  beforeLoad: async ({ context, search: { redirect: target } }) => {
    const session = await context.queryClient.ensureQueryData(sessionQuery());
    if (!session.signed_in) return;
    throw redirect({ href: safeRedirect(target), replace: true });
  },
  component: LoginRoute,
});

function LoginRoute() {
  const { redirect: target, error } = Route.useSearch();
  return <LoginPage redirect={target} error={error === 1} />;
}
