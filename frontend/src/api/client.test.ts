import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { server } from '@/test/server';

import { createAuthRedirect, safeRedirect } from './auth-redirect';
import { ApiError, apiFetch, isRetryable, NetworkError, readableDetail, UnauthorizedError } from './client';
import { createQueryClient, setAuthErrorHandler } from './query-client';

describe('apiFetch', () => {
  it('turns a 422 list into one readable message', async () => {
    server.use(
      http.post('/api/cameras', () =>
        HttpResponse.json(
          {
            detail: [
              { loc: ['body', 'proxy_port'], msg: 'Input should be greater than or equal to 1024' },
              { loc: ['body'], msg: 'Value error, Please fill in: camera IP address' },
            ],
          },
          { status: 422 },
        ),
      ),
    );
    const error = await apiFetch('/api/cameras', { json: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    expect((error as ApiError).message).toBe(
      'proxy_port: Input should be greater than or equal to 1024 · Please fill in: camera IP address',
    );
  });

  it('reads a string detail and returns undefined for 204', async () => {
    server.use(
      http.get('/api/cameras/x', () => HttpResponse.json({ detail: 'Camera not found' }, { status: 404 })),
      http.post('/api/auth/logout', () => new HttpResponse(null, { status: 204 })),
    );
    await expect(apiFetch('/api/cameras/x')).rejects.toThrow('Camera not found');
    await expect(apiFetch('/api/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });

  it('throws UnauthorizedError on 401 unless the caller handles it', async () => {
    server.use(
      http.get('/api/cameras', () => HttpResponse.json({ detail: 'Please sign in again' }, { status: 401 })),
      http.post('/api/auth/login', () =>
        HttpResponse.json({ detail: 'Wrong username or password' }, { status: 401 }),
      ),
    );
    await expect(apiFetch('/api/cameras')).rejects.toBeInstanceOf(UnauthorizedError);
    const login = await apiFetch('/api/auth/login', { json: {}, on401: 'error' }).catch((e: unknown) => e);
    expect(login).toBeInstanceOf(ApiError);
    expect(login).not.toBeInstanceOf(UnauthorizedError);
  });

  it('retries only network errors and gateway answers', () => {
    expect(isRetryable(new NetworkError())).toBe(true);
    expect(isRetryable(new ApiError(502, 'x'))).toBe(true);
    expect(isRetryable(new ApiError(404, 'x'))).toBe(false);
    expect(isRetryable(new UnauthorizedError())).toBe(false);
    expect(readableDetail(undefined)).toBe('');
  });
});

describe('session expiry', () => {
  it('clears the cache and redirects to /login once, with the current path', async () => {
    server.use(
      http.get('/api/cameras', () => HttpResponse.json({ detail: 'Please sign in again' }, { status: 401 })),
    );
    const queryClient = createQueryClient();
    queryClient.setQueryData(['presets', 'p1'], { secret: true });
    const goToLogin = vi.fn();
    const redirect = createAuthRedirect({
      queryClient,
      currentHref: () => '/cameras/cam1?x=1',
      goToLogin,
    });
    setAuthErrorHandler(redirect);
    try {
      const failing = (key: string) =>
        new QueryObserver(queryClient, {
          queryKey: ['cameras', key],
          queryFn: () => apiFetch('/api/cameras'),
          retry: false,
        });
      const observers = [failing('a'), failing('b')];
      const unsubscribe = observers.map((o) => o.subscribe(() => {}));
      await vi.waitFor(() => expect(goToLogin).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(goToLogin).toHaveBeenCalledTimes(1);
      expect(goToLogin).toHaveBeenCalledWith('/cameras/cam1?x=1');
      expect(queryClient.getQueryData(['presets', 'p1'])).toBeUndefined();
      unsubscribe.forEach((u) => u());
    } finally {
      setAuthErrorHandler(null);
    }
  });

  it('does nothing while already on the login page', () => {
    const goToLogin = vi.fn();
    const redirect = createAuthRedirect({
      queryClient: new QueryClient(),
      currentHref: () => '/login?redirect=%2F',
      goToLogin,
    });
    redirect.handle();
    expect(goToLogin).not.toHaveBeenCalled();
  });

  it('only follows same-site redirects', () => {
    expect(safeRedirect('/cameras/abc?x=1')).toBe('/cameras/abc?x=1');
    expect(safeRedirect('//evil.example/x')).toBe('/');
    expect(safeRedirect('/\\evil.example')).toBe('/');
    expect(safeRedirect('https://evil.example')).toBe('/');
    expect(safeRedirect(undefined)).toBe('/');
  });
});
