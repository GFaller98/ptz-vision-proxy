import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { isRetryable, UnauthorizedError } from './client';

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: {
      /** true: the mutation shows its own error feedback; skip the generic error toast. */
      silent?: boolean;
    };
  }
}

export interface AuthErrorHandler {
  /** Called on every 401 from a query or mutation. */
  handle: (error: UnauthorizedError) => void;
  /** Called after a successful sign-in, so the next expiry redirects again. */
  reset: () => void;
}
let authErrorHandler: AuthErrorHandler | null = null;

/** The router registers this once it exists (see src/router.tsx and src/api/auth-redirect.ts). */
export function setAuthErrorHandler(handler: AuthErrorHandler | null): void {
  authErrorHandler = handler;
}

/** The login page calls this after signing in. */
export function notifySignedIn(): void {
  authErrorHandler?.reset();
}

function onAuthError(error: unknown): boolean {
  if (!(error instanceof UnauthorizedError)) return false;
  authErrorHandler?.handle(error);
  return true;
}

/**
 * Query errors render inline (an Alert, a tile badge), never as toasts. Mutation errors toast, unless the
 * mutation sets meta: { silent: true } and handles them itself.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({ onError: onAuthError }),
    mutationCache: new MutationCache({
      onError: (error, _variables, _context, mutation) => {
        if (onAuthError(error)) return;
        if (!mutation.meta?.silent) toast.error(error.message);
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 5_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: true,
        retry: (failureCount, error) => isRetryable(error) && failureCount < 2,
        retryDelay: (attempt) => Math.min(1500 * 2 ** attempt, 8000) + Math.random() * 500,
      },
      // Mutations move cameras; never retry them.
      mutations: { retry: 0 },
    },
  });
}

export const queryClient = createQueryClient();
