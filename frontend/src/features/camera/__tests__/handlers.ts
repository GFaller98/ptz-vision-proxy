import { http, HttpResponse } from 'msw';

import type { Camera, Preset } from '@/api/types';
import { makeCamera } from '@/test/fixtures';

/** Test data only. Addresses come from the documentation range (RFC 5737). */
export function makePreset(overrides: Partial<Preset> = {}): Preset {
  return {
    id: 'preset1',
    camera_id: 'cam1',
    token: '1',
    name: 'Gate',
    kind: 'native',
    alignment_enabled: true,
    setup: 'ready',
    references: 0,
    suggested_references: 0,
    landmarks: 3,
    lighting_labels: [],
    last_status: 'never_run',
    last_result: {},
    last_run_at: null,
    lighting_states: [],
    ...overrides,
  };
}

const jpeg = () =>
  HttpResponse.arrayBuffer(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer, {
    headers: { 'Content-Type': 'image/jpeg' },
  });

/** A camera page backed by one camera; the picture, events and Frigate config answer with defaults. */
export function cameraHandlers(camera: Camera = makeCamera()) {
  return [
    http.get('/api/cameras', () => HttpResponse.json([camera])),
    http.get('/api/cameras/:id', () => HttpResponse.json(camera)),
    http.get('/api/cameras/:id/snapshot', () => jpeg()),
    http.get('/api/cameras/:id/alignment', () =>
      HttpResponse.json({ state: 'not_set_up', message: 'No saved view' }),
    ),
    http.get('/api/cameras/:id/frigate-config', () =>
      HttpResponse.json({ yaml: 'cameras:\n  front_gate:\n    onvif:\n      host: 192.0.2.1\n' }),
    ),
    http.get('/api/events', () => HttpResponse.json([])),
  ];
}
