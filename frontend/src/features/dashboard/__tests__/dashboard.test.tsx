import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import type { Alignment, Camera } from '@/api/types';
import { renderApp } from '@/test/app';
import { makeCamera, makeJob } from '@/test/fixtures';
import { server } from '@/test/server';

import { calibration, jpeg, makeMeasured, makeNoMatch, makePreset, snapshotOk } from './handlers';

// useNow in src/lib/use-now.ts resubscribes on every render and resets its clock, which loops when several
// pictures mount at once (reported to WP0). A plain clock keeps these tests about the dashboard.
vi.mock('@/lib/use-now', () => ({ useNow: () => Date.now() }));

const ready = (overrides: Partial<Camera> = {}) =>
  makeCamera({ calibration, presets: [makePreset()], presets_total: 1, presets_ready: 1, ...overrides });

function withCameras(cameras: Camera[], alignment?: (id: string) => Alignment) {
  const alignmentCalls: string[] = [];
  server.use(
    http.get('/api/cameras', () => HttpResponse.json(cameras)),
    snapshotOk,
    http.get('/api/cameras/:id/alignment', ({ params }) => {
      const id = String(params.id);
      alignmentCalls.push(id);
      return HttpResponse.json(alignment ? alignment(id) : makeMeasured());
    }),
  );
  return { alignmentCalls };
}

async function tile(name: string) {
  return screen.findByRole('article', { name });
}

describe('dashboard', () => {
  it('shows the welcome screen with Add camera when there is no camera', async () => {
    withCameras([]);
    const { router } = renderApp('/');
    expect(await screen.findByText('Keep your PTZ cameras on the exact spot')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add your first camera/i })).toBeInTheDocument();

    // Simulation is enabled in the default handlers: the simulator shortcut preselects its driver.
    await userEvent.click(await screen.findByRole('button', { name: /try a simulated camera/i }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ add: 1, driver: 'simulation' }));
  });

  it('keeps the last good picture when a later poll fails', async () => {
    let call = 0;
    withCameras([ready()]);
    server.use(
      http.get('/api/cameras/:id/snapshot', () => {
        call += 1;
        return call === 1 ? jpeg() : HttpResponse.json({ detail: 'Camera offline' }, { status: 502 });
      }),
    );
    const { queryClient } = renderApp('/');
    const image = await screen.findByRole('img', { name: 'Front gate, live picture' });
    const src = image.getAttribute('src');

    await queryClient.refetchQueries({ queryKey: ['snapshot', 'cam1'] });
    await waitFor(() => expect(call).toBeGreaterThan(1));
    await waitFor(() => expect(queryClient.getQueryState(['snapshot', 'cam1', 640])?.status).toBe('error'));
    expect(screen.getByRole('img', { name: 'Front gate, live picture' })).toHaveAttribute('src', src);
    expect(screen.queryByText('No picture from the camera')).not.toBeInTheDocument();
  });

  it('keeps the previous alignment result, dimmed, after a failed check', async () => {
    let call = 0;
    withCameras([ready()]);
    server.use(
      http.get('/api/cameras/:id/alignment', () => {
        call += 1;
        return call === 1
          ? HttpResponse.json(makeMeasured())
          : HttpResponse.json({ detail: 'Internal Server Error' }, { status: 500 });
      }),
    );
    const { queryClient } = renderApp('/');
    const front = await tile('Front gate');
    expect(await within(front).findByText('On target')).toBeInTheDocument();

    await queryClient.refetchQueries({ queryKey: ['alignment', 'cam1'] });
    expect(await within(front).findByText(/Last check failed/)).toBeInTheDocument();
    // The previous answer stays instead of an error panel.
    expect(within(front).getByText('On target')).toBeInTheDocument();
    expect(within(front).queryByText('Couldn’t check alignment')).not.toBeInTheDocument();
  });

  it('summarises a camera in a hover card on its sidebar entry', async () => {
    withCameras([ready()]);
    renderApp('/');
    await tile('Front gate');
    // The status dot names the tone before the camera name.
    const sidebarLink = await screen.findByRole('link', { name: /^On target\s*Front gate$/ });
    await userEvent.hover(sidebarLink);
    const content = await waitFor(
      () => {
        const element = document.querySelector<HTMLElement>('[data-slot="hover-card-content"]');
        expect(element).not.toBeNull();
        return element as HTMLElement;
      },
      { timeout: 2000 },
    );
    expect(within(content).getByText('1/1 presets ready')).toBeInTheDocument();
    expect(within(content).getByText('Calibrated')).toBeInTheDocument();
    expect(within(content).getByText(/On target/, { selector: 'p' })).toBeInTheDocument();
  });

  it('offers Live in the refresh menu only when a camera streams through go2rtc', async () => {
    vi.stubGlobal('MediaSource', { isTypeSupported: () => true });
    vi.stubGlobal(
      'WebSocket',
      class {
        close() {}
        send() {}
      },
    );
    try {
      withCameras([ready({ live_preview: true })]);
      const first = renderApp('/');
      await userEvent.click(await screen.findByRole('combobox', { name: 'Picture refresh' }));
      expect(await screen.findByRole('option', { name: /^Live/ })).toBeInTheDocument();
      first.unmount();

      withCameras([ready({ live_preview: false })]);
      renderApp('/');
      await userEvent.click(await screen.findByRole('combobox', { name: 'Picture refresh' }));
      expect(await screen.findByRole('option', { name: /^Auto/ })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: /^Live/ })).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not ask for alignment when no preset has a saved view', async () => {
    const { alignmentCalls } = withCameras([
      makeCamera({ id: 'cam1', name: 'Front gate', presets: [], presets_total: 0, presets_ready: 0 }),
      makeCamera({
        id: 'cam2',
        name: 'Back yard',
        presets: [makePreset({ camera_id: 'cam2', references: 0, setup: 'needs_reference' })],
      }),
    ]);
    renderApp('/');
    const front = await tile('Front gate');
    expect(await within(front).findByText('No presets yet')).toBeInTheDocument();
    const back = await tile('Back yard');
    expect(within(back).getByText('No saved preset views yet')).toBeInTheDocument();
    expect(within(back).getByRole('link', { name: /set up presets/i })).toHaveAttribute(
      'href',
      '/cameras/cam2',
    );
    await screen.findAllByRole('img', { name: /live picture/ });
    expect(alignmentCalls).toEqual([]);
  });

  it('offers the right action for each alignment result', async () => {
    const results: Record<string, Alignment> = {
      a: makeMeasured(),
      b: makeMeasured({ within_tolerance: false, distance: 6, dx: 6, dy: 0 }),
      c: makeMeasured({ within_tolerance: false, too_far: true, distance: 300, dx: 300, dy: 0 }),
      d: makeNoMatch(),
    };
    withCameras(
      [
        ready({ id: 'a', name: 'On target cam' }),
        ready({ id: 'b', name: 'Off target cam' }),
        ready({ id: 'c', name: 'Too far cam' }),
        ready({ id: 'd', name: 'Lost cam' }),
        ready({ id: 'e', name: 'Uncalibrated cam', calibration: null }),
      ],
      (id) => (id === 'e' ? makeMeasured({ within_tolerance: false, distance: 6 }) : results[id]!),
    );
    renderApp('/');

    const onTarget = await tile('On target cam');
    expect(await within(onTarget).findByText('On target')).toBeInTheDocument();
    expect(within(onTarget).getByRole('button', { name: /compare/i })).toBeInTheDocument();
    expect(within(onTarget).queryByRole('button', { name: /correct now/i })).not.toBeInTheDocument();

    const off = await tile('Off target cam');
    expect(await within(off).findByRole('button', { name: /correct now/i })).toBeInTheDocument();

    const far = await tile('Too far cam');
    expect(await within(far).findByRole('button', { name: /re-send to preset/i })).toBeInTheDocument();

    const lost = await tile('Lost cam');
    expect(await within(lost).findByRole('button', { name: /send to “gate”/i })).toBeInTheDocument();
    expect(within(lost).getByText('View doesn’t match a saved view')).toBeInTheDocument();

    const uncalibrated = await tile('Uncalibrated cam');
    expect(await within(uncalibrated).findByRole('link', { name: /calibrate first/i })).toHaveAttribute(
      'href',
      '/cameras/e',
    );
  });

  it('corrects from where the camera is with skip_goto: true', async () => {
    let body: unknown;
    withCameras([ready()], () => makeMeasured({ within_tolerance: false, distance: 6, dx: 6, dy: 0 }));
    server.use(
      http.post('/api/presets/:id/align', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(makeJob({ kind: 'align', preset_id: 'preset1' }));
      }),
    );
    renderApp('/');
    await userEvent.click(await screen.findByRole('button', { name: /correct now/i }));
    await waitFor(() => expect(body).toEqual({ skip_goto: true }));
    // The job is seeded at once: its progress shows over the picture.
    expect(await screen.findByText(/Aligning/)).toBeInTheDocument();
  });

  it('shows the error with Try again when the check fails', async () => {
    withCameras([ready()]);
    let calls = 0;
    server.use(
      http.get('/api/cameras/:id/alignment', () => {
        calls += 1;
        return HttpResponse.json({ detail: 'Could not get a picture from the camera' }, { status: 400 });
      }),
    );
    renderApp('/');
    expect(await screen.findByText('Couldn’t check alignment')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(calls).toBe(2));
  });

  it('counts cameras per filter and filters the grid', async () => {
    withCameras([
      ready({ id: 'a', name: 'Fine cam' }),
      ready({ id: 'b', name: 'Moving cam', job: makeJob({ camera_id: 'b' }) }),
      makeCamera({ id: 'c', name: 'Bare cam', presets: [], calibration: null }),
    ]);
    const { router } = renderApp('/');
    await within(await tile('Fine cam')).findByText('On target');

    const tabs = screen.getByRole('tablist', { name: 'Filter cameras' });
    expect(within(tabs).getByRole('tab', { name: /^All\s*3$/ })).toBeInTheDocument();
    expect(within(tabs).getByRole('tab', { name: /Needs attention\s*1/ })).toBeInTheDocument();
    expect(within(tabs).getByRole('tab', { name: /Moving\s*1/ })).toBeInTheDocument();
    expect(screen.getByText(/3 cameras · 1 on target · 1 needs attention · 1 moving/)).toBeInTheDocument();

    await userEvent.click(within(tabs).getByRole('tab', { name: /Needs attention/ }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ filter: 'attention' }));
    expect(screen.getByRole('article', { name: 'Bare cam' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Fine cam' })).not.toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Moving cam' })).not.toBeInTheDocument();
  });

  it('staggers the first picture requests', async () => {
    const started: { id: string; at: number }[] = [];
    withCameras([
      ready({ id: 'a', name: 'One' }),
      ready({ id: 'b', name: 'Two' }),
      ready({ id: 'c', name: 'Three' }),
    ]);
    server.use(
      http.get('/api/cameras/:id/snapshot', ({ params }) => {
        started.push({ id: String(params.id), at: performance.now() });
        return jpeg();
      }),
    );
    renderApp('/');
    await waitFor(() => expect(started.length).toBeGreaterThanOrEqual(3), { timeout: 3000 });
    expect(started.slice(0, 3).map((s) => s.id)).toEqual(['a', 'b', 'c']);
    const [a, b, c] = started;
    // Auto refresh, simulated cameras: 5 s / 3 tiles is over the 600 ms cap, so tiles start 600 ms apart.
    expect(b!.at - a!.at).toBeGreaterThan(450);
    expect(c!.at - b!.at).toBeGreaterThan(450);
  });

  it('opens Compare from a tile with the preset in the URL', async () => {
    withCameras([ready()]);
    server.use(
      http.get('/api/presets/:id', () => HttpResponse.json({ detail: 'not needed' }, { status: 404 })),
    );
    const { router } = renderApp('/');
    const card = await tile('Front gate');
    await userEvent.click(await within(card).findByRole('button', { name: /compare/i }));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ compare: 'preset1', camera: 'cam1' }),
    );
    expect(await screen.findByRole('dialog', { name: 'Compare with the saved view' })).toBeInTheDocument();
  });
});
