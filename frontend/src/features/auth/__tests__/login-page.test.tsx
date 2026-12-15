import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { renderApp } from '@/test/app';
import { makeCamera, signedOut } from '@/test/fixtures';
import { server } from '@/test/server';

async function signIn(password = 'correct-horse-battery') {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Username'), 'admin');
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('login page', () => {
  let sentBody: unknown;
  beforeEach(() => {
    sentBody = undefined;
    server.use(
      http.get('/api/auth/session', () => HttpResponse.json(signedOut)),
      http.get('/api/cameras/:id', ({ params }) => HttpResponse.json(makeCamera({ id: String(params.id) }))),
      http.get('/api/cameras/:id/snapshot', () => HttpResponse.json({ detail: 'offline' }, { status: 502 })),
      http.post('/api/auth/login', async ({ request }) => {
        sentBody = await request.json();
        return new HttpResponse(null, { status: 204 });
      }),
    );
  });

  it('sends JSON and returns to the page that asked for the sign-in', async () => {
    const { router } = renderApp('/login?redirect=%2Fcameras%2Fcam9');
    await signIn();
    await waitFor(() => expect(router.state.location.pathname).toBe('/cameras/cam9'));
    expect(sentBody).toEqual({ username: 'admin', password: 'correct-horse-battery' });
  });

  it('ignores redirects to other sites', async () => {
    const { router } = renderApp('/login?redirect=%2F%2Fevil.example%2Fsteal');
    await signIn();
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(router.state.location.href).not.toContain('evil');
  });

  it('shows a readable message for a wrong password and for too many attempts', async () => {
    server.use(
      http.post('/api/auth/login', () =>
        HttpResponse.json({ detail: 'Wrong username or password' }, { status: 401 }),
      ),
    );
    const { router } = renderApp('/login');
    await signIn('nope');
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password');
    expect(router.state.location.pathname).toBe('/login');

    server.use(
      http.post('/api/auth/login', () =>
        HttpResponse.json({ detail: 'Too many attempts, wait a minute' }, { status: 429 }),
      ),
    );
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Too many attempts, wait a minute'),
    );
  });

  it('shows the error from the form fallback route (?error=1)', async () => {
    renderApp('/login?error=1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password');
  });

  it('sends signed-out visitors to the login page and remembers where they were going', async () => {
    const { router } = renderApp('/cameras/cam1/settings');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toEqual({ redirect: '/cameras/cam1/settings' });
  });
});
