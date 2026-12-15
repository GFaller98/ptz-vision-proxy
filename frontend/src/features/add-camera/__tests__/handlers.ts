import { http, HttpResponse } from 'msw';

import { makeCamera } from '@/test/fixtures';

import { catalog, drivers } from './fixtures';

/** Answers the add-camera dialog needs. Tests override detect, test and create with server.use(...). */
export const addCameraHandlers = [
  http.get('/api/catalog', () => HttpResponse.json(catalog)),
  http.get('/api/drivers', () => HttpResponse.json(drivers)),
  http.get('/api/cameras', () =>
    HttpResponse.json([
      makeCamera({ id: 'cam1', proxy_port: 2000 }),
      makeCamera({ id: 'cam2', proxy_port: 2001 }),
    ]),
  ),
];
