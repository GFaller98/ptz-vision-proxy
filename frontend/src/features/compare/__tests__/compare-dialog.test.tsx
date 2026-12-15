import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { renderApp } from '@/test/app';
import { makeCamera, makeJob } from '@/test/fixtures';
import { server } from '@/test/server';
import {
  calibration,
  makeCheck,
  makeDetail,
  makeLandmark,
  makeMeasured,
  makePreset,
  snapshotOk,
} from '@/features/dashboard/__tests__/handlers';

// See dashboard.test.tsx: useNow loops when several pictures mount at once (reported to WP0).
vi.mock('@/lib/use-now', () => ({ useNow: () => Date.now() }));

const camera = makeCamera({ calibration, presets: [makePreset()], presets_total: 1, presets_ready: 1 });

function setup(check = makeCheck()) {
  const checks: string[] = [];
  server.use(
    http.get('/api/cameras', () => HttpResponse.json([camera])),
    snapshotOk,
    http.get('/api/cameras/:id/alignment', () => HttpResponse.json(makeMeasured())),
    http.get('/api/presets/:id', () =>
      HttpResponse.json(
        makeDetail({
          landmark_list: [
            makeLandmark({ id: 'lm1', x: 0.1, y: 0.1 }),
            makeLandmark({ id: 'lm2', x: 0.6, y: 0.5 }),
          ],
        }),
      ),
    ),
    http.post('/api/presets/:id/check', ({ params }) => {
      checks.push(String(params.id));
      return HttpResponse.json(check);
    }),
  );
  return { checks };
}

const twoLandmarks = makeCheck({
  dx: 12,
  dy: -4,
  distance: 12.6,
  within_tolerance: false,
  landmarks: [
    { id: 'lm1', x: 0.11, y: 0.09, w: 0.1, h: 0.1, found: true },
    { id: 'lm2', x: 0.61, y: 0.49, w: 0.1, h: 0.1, found: false },
  ],
});

describe('CompareDialog', () => {
  it('measures on open and draws found, missing and saved landmarks with the correction arrow', async () => {
    const { checks } = setup(twoLandmarks);
    renderApp('/?compare=preset1&camera=cam1');
    const dialog = await screen.findByRole('dialog', { name: 'Compare with the saved view' });
    await waitFor(() => expect(checks).toEqual(['preset1']));

    await waitFor(() => expect(dialog.querySelectorAll('[data-landmark="found"]')).toHaveLength(1));
    const missing = dialog.querySelectorAll('[data-landmark="missing"]');
    expect(missing).toHaveLength(1);
    // Missing landmarks are dashed, at their saved position.
    expect(missing[0]).toHaveAttribute('stroke-dasharray');
    expect(missing[0]).toHaveAttribute('x', '0.6');
    expect(dialog.querySelector('[data-testid="correction-arrow"]')).not.toBeNull();
    expect(screen.getByText('+12.0 px, −4.0 px')).toBeInTheDocument();
    expect(screen.getByText('95%')).toBeInTheDocument();
  });

  it('runs a new check with Check again', async () => {
    const { checks } = setup(twoLandmarks);
    renderApp('/?compare=preset1&camera=cam1');
    await screen.findByRole('dialog');
    await waitFor(() => expect(checks).toHaveLength(1));
    await userEvent.click(await screen.findByRole('button', { name: /check again/i }));
    await waitFor(() => expect(checks).toHaveLength(2));
  });

  it('explains a picture that matches no saved view', async () => {
    setup(makeCheck({ ok: false, dx: null, dy: null, distance: null, reason: 'Too few landmarks found.' }));
    renderApp('/?compare=preset1&camera=cam1');
    expect(await screen.findByText(/This picture doesn’t match “Gate”/)).toBeInTheDocument();
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(dialog.querySelectorAll('[data-landmark="saved"]')).toHaveLength(2));
    expect(dialog.querySelector('[data-testid="correction-arrow"]')).toBeNull();
  });

  it('sends the camera to the preset with Go + align and closes', async () => {
    let body: unknown;
    setup(twoLandmarks);
    server.use(
      http.post('/api/presets/:id/align', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(makeJob({ kind: 'align', preset_id: 'preset1' }));
      }),
    );
    const { router } = renderApp('/?compare=preset1&camera=cam1');
    await screen.findByRole('dialog');
    await userEvent.click(screen.getByRole('button', { name: /go \+ align/i }));
    await waitFor(() => expect(body).toEqual({ skip_goto: false }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(router.state.location.search).not.toHaveProperty('compare');
  });
});
