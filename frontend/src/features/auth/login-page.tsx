import { useForm } from '@tanstack/react-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { AlertCircle, Loader2 } from 'lucide-react';
import { z } from 'zod';

import { safeRedirect } from '@/api/auth-redirect';
import { ApiError, apiFetch } from '@/api/client';
import { qk } from '@/api/keys';
import { healthQuery } from '@/api/queries/session';
import { notifySignedIn } from '@/api/query-client';
import type { Session } from '@/api/types';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';

const schema = z.object({
  username: z.string().trim().min(1, 'Enter your username'),
  password: z.string().min(1, 'Enter your password'),
});

export const WRONG_CREDENTIALS = 'Wrong username or password';
export const TOO_MANY_ATTEMPTS = 'Too many attempts, wait a minute';

function loginMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return WRONG_CREDENTIALS;
    if (error.status === 429) return TOO_MANY_ATTEMPTS;
  }
  return error instanceof Error ? error.message : String(error);
}

export interface LoginPageProps {
  /** Where to go after signing in (only same-site paths are followed). */
  redirect?: string;
  /** Set by the form fallback route (POST /login) after a wrong password. */
  error?: boolean;
}

export function LoginPage({ redirect, error: formError }: LoginPageProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: health } = useQuery(healthQuery());

  const login = useMutation({
    mutationFn: (values: { username: string; password: string }) =>
      apiFetch<void>('/api/auth/login', { json: values, on401: 'error' }),
    meta: { silent: true },
    onSuccess: async (_data, values) => {
      notifySignedIn();
      queryClient.setQueryData<Session>(qk.session, { signed_in: true, username: values.username.trim() });
      await router.navigate({ href: safeRedirect(redirect), replace: true });
    },
  });

  const form = useForm({
    defaultValues: { username: '', password: '' },
    validators: { onSubmit: schema },
    onSubmit: async ({ value }) => {
      await login
        .mutateAsync({ username: value.username.trim(), password: value.password })
        .catch(() => undefined);
    },
  });

  const message = login.error
    ? loginMessage(login.error)
    : formError && !login.isPending
      ? WRONG_CREDENTIALS
      : null;

  return (
    <div className="relative flex min-h-svh flex-col items-center justify-center gap-6 bg-muted/40 p-4">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,var(--color-info-bg),transparent_60%)] opacity-70"
      />
      <div className="relative flex w-full max-w-sm flex-col gap-6">
        <div className="flex items-center gap-3 self-center">
          <img src="/logo.svg" alt="" className="size-10 rounded-xl shadow-sm" />
          <span className="text-lg font-semibold tracking-tight">PTZ Vision Proxy</span>
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">Sign in</CardTitle>
            <CardDescription>Keeps your PTZ cameras pointing at exactly the saved spot.</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                void form.handleSubmit();
              }}
            >
              <FieldGroup>
                {message ? (
                  <Alert variant="destructive" role="alert">
                    <AlertCircle />
                    <AlertDescription>{message}</AlertDescription>
                  </Alert>
                ) : null}
                <form.Field name="username">
                  {(field) => {
                    const invalid = field.state.meta.isTouched && !field.state.meta.isValid;
                    return (
                      <Field data-invalid={invalid || undefined}>
                        <FieldLabel htmlFor={field.name}>Username</FieldLabel>
                        <Input
                          id={field.name}
                          name={field.name}
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(event) => field.handleChange(event.target.value)}
                          autoComplete="username"
                          autoCapitalize="none"
                          spellCheck={false}
                          autoFocus
                          aria-invalid={invalid || undefined}
                        />
                        {invalid ? <FieldError errors={field.state.meta.errors} /> : null}
                      </Field>
                    );
                  }}
                </form.Field>
                <form.Field name="password">
                  {(field) => {
                    const invalid = field.state.meta.isTouched && !field.state.meta.isValid;
                    return (
                      <Field data-invalid={invalid || undefined}>
                        <FieldLabel htmlFor={field.name}>Password</FieldLabel>
                        <PasswordInput
                          id={field.name}
                          name={field.name}
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(event) => field.handleChange(event.target.value)}
                          autoComplete="current-password"
                          aria-invalid={invalid || undefined}
                        />
                        {invalid ? <FieldError errors={field.state.meta.errors} /> : null}
                      </Field>
                    );
                  }}
                </form.Field>
                <form.Subscribe selector={(state) => state.isSubmitting}>
                  {(submitting) => (
                    <Button type="submit" className="w-full" disabled={submitting || login.isPending}>
                      {submitting || login.isPending ? <Loader2 className="animate-spin" /> : null}
                      Sign in
                    </Button>
                  )}
                </form.Subscribe>
              </FieldGroup>
            </form>
          </CardContent>
        </Card>
        <p className="text-center text-xs text-muted-foreground">
          {health ? <>PTZ Vision Proxy v{health.app_version} · </> : null}
          Envisioned by{' '}
          <a
            href="mailto:contato@gfaller.dev"
            className="underline-offset-2 hover:text-foreground hover:underline"
          >
            GFaller.dev
          </a>
        </p>
      </div>
    </div>
  );
}
