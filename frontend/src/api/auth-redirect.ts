import type { QueryClient } from '@tanstack/react-query';

export interface AuthRedirectDeps {
  queryClient: QueryClient;
  /** Current path + search, e.g. "/cameras/abc?x=1". */
  currentHref: () => string;
  goToLogin: (redirect: string | undefined) => void;
}

/**
 * What happens when the session expires: drop every cached answer (they belong to the old session) and go
 * to the login page once, remembering where the user was. Several queries failing together redirect once.
 */
export function createAuthRedirect({ queryClient, currentHref, goToLogin }: AuthRedirectDeps) {
  let redirecting = false;
  return {
    handle(): void {
      if (redirecting) return;
      const href = currentHref();
      if (href.startsWith('/login')) return;
      redirecting = true;
      queryClient.clear();
      goToLogin(href === '/' ? undefined : href);
    },
    /** Call after a successful sign-in. */
    reset(): void {
      redirecting = false;
    },
  };
}

/** Only same-site paths: "/x" yes; "//evil.example", "/\\evil" and "https://..." no. */
export function safeRedirect(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/';
  if (value.startsWith('//') || value.startsWith('/\\')) return '/';
  return value;
}
