import { http, HttpResponse } from 'msw';

import type { Capture, Landmark, LightingSlot, LightingState, PresetDetail, Reference } from '@/api/types';
import { makeCamera, makePresetDetail } from '@/test/fixtures';

/** Test data for the preset studio. Pictures are fake JPEG bytes; no real camera is involved. */
export function makeReference(overrides: Partial<Reference> = {}): Reference {
  const id = overrides.id ?? 'ref-day';
  return {
    id,
    label: 'Daylight',
    lighting: {
      brightness: 140,
      saturation: 90,
      infrared: false,
      label: 'Daylight',
      state: 'day',
      borderline: false,
    },
    status: 'active',
    is_master: true,
    offset: [0, 0],
    width: 1280,
    height: 720,
    use_count: 0,
    last_used_at: null,
    created_at: '2026-12-15T10:00:00+00:00',
    image_url: `/api/references/${id}/image`,
    state: 'day',
    state_source: 'detected',
    ...overrides,
  };
}

export function makeLandmark(overrides: Partial<Landmark> = {}): Landmark {
  return {
    id: 'lm1',
    label: 'Landmark 1',
    x: 0.4,
    y: 0.4,
    w: 0.1,
    h: 0.1,
    badge: 'green',
    reason: 'Distinctive fixed detail',
    enabled: true,
    source: 'click',
    per_reference: {},
    ...overrides,
  };
}

const LABELS: Record<LightingState, string> = {
  day: 'Daylight',
  night_color: 'Night (lamps)',
  night_ir: 'Night (infrared)',
};

/** lighting_slots as the server builds them from the reference list. */
export function slotsFor(references: Reference[]): LightingSlot[] {
  return (Object.keys(LABELS) as LightingState[]).map((state) => {
    const inState = references.filter((r) => r.state === state);
    const active = inState.filter((r) => r.status === 'active');
    return {
      state,
      label: LABELS[state],
      active_ids: active.map((r) => r.id),
      suggested_ids: inState.filter((r) => r.status === 'suggested').map((r) => r.id),
      has_master: active.some((r) => r.is_master),
      landmarks_ok: 0,
      landmarks_total: 0,
      stats: null,
    };
  });
}

export function studioPreset(overrides: Partial<PresetDetail> = {}): PresetDetail {
  const references = overrides.reference_list ?? [makeReference()];
  return makePresetDetail({
    reference_list: references,
    lighting_slots: slotsFor(references),
    landmark_list: [makeLandmark()],
    frame: references.length ? { width: 1280, height: 720 } : null,
    ...overrides,
  });
}

export function makeCapture(overrides: Partial<Capture> = {}): Capture {
  return {
    capture_id: 'cap1',
    capture_url: '/api/captures/cap1',
    lighting: {
      brightness: 140,
      saturation: 90,
      infrared: false,
      label: 'Daylight',
      state: 'day',
      borderline: false,
    },
    width: 1280,
    height: 720,
    estimate: {
      ok: true,
      dx: 12,
      dy: -4,
      confidence: 0.9,
      method: 'matched “Daylight”',
      reason: null,
      reference_id: 'ref-day',
    },
    first: false,
    slot: { state: 'day', active: 1, suggested: 0 },
    ...overrides,
  };
}

export interface Recorded {
  method: string;
  path: string;
  body: unknown;
}

/**
 * A small fake backend for one preset. Every write is recorded; writes answer with `next(preset)` when given,
 * else with the current preset.
 */
export function studioServer(initial: PresetDetail, options: { capture?: Capture } = {}) {
  let preset = initial;
  const requests: Recorded[] = [];
  const record = async (request: Request) => {
    const url = new URL(request.url);
    let body: unknown = null;
    try {
      body = await request.clone().json();
    } catch {
      body = null;
    }
    requests.push({ method: request.method, path: url.pathname, body });
  };
  const jpeg = () =>
    new HttpResponse(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
      headers: {
        'Content-Type': 'image/jpeg',
        'X-Lighting-State': 'day',
        'X-Lighting-Brightness': '140',
        'X-Lighting-Saturation': '90',
        'X-Lighting-Borderline': 'false',
      },
    });

  const handlers = [
    http.get('/api/presets/:id', () => HttpResponse.json(preset)),
    http.get('/api/cameras/:id', () => HttpResponse.json(makeCamera({ id: preset.camera.id }))),
    http.get('/api/cameras/:id/snapshot', () => jpeg()),
    http.get('/api/references/:id/image', () => jpeg()),
    http.get('/api/captures/:id', () => jpeg()),
    http.post('/api/presets/:id/capture', async ({ request }) => {
      await record(request);
      return HttpResponse.json(options.capture ?? makeCapture());
    }),
    http.post('/api/presets/:id/references', async ({ request }) => {
      await record(request);
      return HttpResponse.json(preset);
    }),
    http.patch('/api/presets/:id', async ({ request }) => {
      await record(request);
      const body = (await request.clone().json()) as Partial<PresetDetail>;
      preset = { ...preset, ...body };
      return HttpResponse.json(preset);
    }),
    http.post('/api/presets/:id/landmarks', async ({ request }) => {
      await record(request);
      const landmark = makeLandmark({ id: 'lm-new', label: 'Landmark 2' });
      preset = { ...preset, landmark_list: [...preset.landmark_list, landmark] };
      return HttpResponse.json({ landmark, preset });
    }),
    http.patch('/api/landmarks/:id', async ({ request, params }) => {
      await record(request);
      const body = (await request.clone().json()) as Partial<Landmark>;
      preset = {
        ...preset,
        landmark_list: preset.landmark_list.map((m) => (m.id === params.id ? { ...m, ...body } : m)),
      };
      return HttpResponse.json(preset);
    }),
    http.delete('/api/landmarks/:id', async ({ request, params }) => {
      await record(request);
      preset = { ...preset, landmark_list: preset.landmark_list.filter((m) => m.id !== params.id) };
      return HttpResponse.json(preset);
    }),
    http.patch('/api/references/:id', async ({ request }) => {
      await record(request);
      return HttpResponse.json(preset);
    }),
    http.delete('/api/references/:id', async ({ request }) => {
      await record(request);
      return HttpResponse.json(preset);
    }),
    http.post('/api/cameras/:id/nudge', async ({ request }) => {
      await record(request);
      return HttpResponse.json({ pan: 0.01, tilt: 0, calibrated: true });
    }),
  ];

  return {
    handlers,
    requests,
    /** Requests of one method whose path ends with `suffix`. */
    sent: (method: string, suffix: string) =>
      requests.filter((r) => r.method === method && r.path.endsWith(suffix)),
    setPreset: (next: PresetDetail) => {
      preset = next;
    },
  };
}
