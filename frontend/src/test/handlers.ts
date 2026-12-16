import { http, HttpResponse } from 'msw';

import { health, makeCamera, signedIn } from './fixtures';

/**
 * Default answers for every test. Tests override one with server.use(...). Feature folders keep their own
 * extra handlers in features/<name>/__tests__/handlers.ts.
 */
export const handlers = [
  http.get('/api/auth/session', () => HttpResponse.json(signedIn)),
  http.get('/api/health', () => HttpResponse.json(health)),
  http.get('/api/settings', () => HttpResponse.json({ simulation_enabled: true })),
  http.get('/api/cameras', () => HttpResponse.json([makeCamera()])),
  http.get('/api/cameras/:id/job', () => HttpResponse.json(null)),
  // No kept picture unless a test says otherwise.
  http.get('/api/cameras/:id/snapshot/last', () =>
    HttpResponse.json({ detail: 'No picture of this camera yet' }, { status: 404 }),
  ),
];
