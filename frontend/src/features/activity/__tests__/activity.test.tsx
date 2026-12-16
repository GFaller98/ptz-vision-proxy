import { configure, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import type { ActivityEvent } from '@/api/types';
import { cameraHandlers } from '@/features/camera/__tests__/handlers';
import { renderApp } from '@/test/app';
import { makeCamera } from '@/test/fixtures';
import { server } from '@/test/server';

import { flattenEvents, groupByDay } from '../events-model';

// The whole app renders here and route chunks load lazily; the first screen can take over a second in CI.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

function event(n: number, overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    id: `e${String(n).padStart(3, '0')}`,
    camera_id: 'cam1',
    preset_id: null,
    kind: 'align_aligned',
    level: 'success',
    message: `Event ${n}`,
    details: {},
    created_at: new Date(Date.UTC(2026, 11, 15, 10, 0, 0) - n * 60_000).toISOString(),
    ...overrides,
  };
}

describe('events model', () => {
  it('drops duplicates across pages and groups by day', () => {
    const pages = [
      [event(1), event(2)],
      [event(2), event(3, { created_at: '2026-12-10T10:00:00Z' })],
    ];
    const flat = flattenEvents(pages);
    expect(flat.map((e) => e.id)).toEqual(['e001', 'e002', 'e003']);
    expect(groupByDay(flat).map((d) => d.events.length)).toEqual([2, 1]);
  });
});

describe('activity page', () => {
  it('loads older pages with `before` and stops at the end', async () => {
    const befores: (string | null)[] = [];
    server.use(
      http.get('/api/events', ({ request }) => {
        const before = new URL(request.url).searchParams.get('before');
        befores.push(before);
        if (!before) return HttpResponse.json(Array.from({ length: 50 }, (_, i) => event(i + 1)));
        return HttpResponse.json([event(51), event(52)]);
      }),
      ...cameraHandlers(makeCamera()),
    );
    renderApp('/activity');
    expect(await screen.findByText('Event 1')).toBeInTheDocument();
    expect(await screen.findByText('Event 52')).toBeInTheDocument();
    expect(befores).toContain('e050');
    await waitFor(() => expect(screen.getByText('That is everything.')).toBeInTheDocument());
  });

  it('shows the camera name in global mode and an empty state when nothing happened', async () => {
    server.use(
      http.get('/api/events', () => HttpResponse.json([event(1)])),
      ...cameraHandlers(makeCamera()),
    );
    const first = renderApp('/activity');
    expect(await screen.findByRole('link', { name: 'Front gate' })).toBeInTheDocument();
    first.unmount();

    server.use(http.get('/api/events', () => HttpResponse.json([])));
    renderApp('/cameras/cam1/activity');
    expect(await screen.findByText('Nothing has happened yet')).toBeInTheDocument();
  });

  it('shows an error with a retry when the first page fails', async () => {
    server.use(
      http.get('/api/events', () => HttpResponse.json({ detail: 'Database locked' }, { status: 500 })),
      ...cameraHandlers(makeCamera()),
    );
    renderApp('/activity');
    expect(await screen.findByText('Could not load the activity')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
