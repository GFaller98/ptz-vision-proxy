import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { renderApp } from '@/test/app';
import { makeCamera, makePresetDetail } from '@/test/fixtures';
import { server } from '@/test/server';

import { cameraHandlers, makePreset } from './handlers';

// The whole app renders here and route chunks load lazily; the first screen can take over a second in CI.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const tapo = () =>
  makeCamera({ adapter_type: 'tplink_tapo', driver: 'tplink_tapo', driver_label: 'TP-Link Tapo' });

describe('camera page', () => {
  it('shows the live picture and status at once, with no numbered steps', async () => {
    server.use(...cameraHandlers(makeCamera({ presets: [makePreset()] })));
    renderApp('/cameras/cam1');
    expect(await screen.findByRole('img', { name: 'Live picture from Front gate' })).toBeInTheDocument();
    const status = screen.getByLabelText('Camera status');
    expect(within(status).getByText('Not calibrated')).toBeInTheDocument();
    expect(within(status).getByText('Frigate port 2001')).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Gate' })).toBeInTheDocument();
    expect(screen.queryByText(/^1$/)).not.toBeInTheDocument();
  });

  it('shows the simulator only for simulated cameras', async () => {
    server.use(...cameraHandlers(makeCamera()));
    const first = renderApp('/cameras/cam1');
    expect(await screen.findByText('Simulator')).toBeInTheDocument();
    first.unmount();

    server.use(...cameraHandlers(tapo()));
    renderApp('/cameras/cam1');
    expect(await screen.findByRole('img', { name: 'Live picture from Front gate' })).toBeInTheDocument();
    expect(screen.queryByText('Simulator')).not.toBeInTheDocument();
    expect(screen.getByText('192.0.2.10:2020')).toBeInTheDocument();
  });

  it('switches the simulated lighting', async () => {
    let body: unknown;
    server.use(
      ...cameraHandlers(makeCamera()),
      http.post('/api/cameras/:id/simulate', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ lighting: 'night_ir', inverted: false });
      }),
    );
    renderApp('/cameras/cam1');
    await userEvent.click(await screen.findByRole('radio', { name: 'Night (infrared)' }));
    await waitFor(() => expect(body).toEqual({ lighting: 'night_ir' }));
  });

  it('copies the Frigate config to the clipboard', async () => {
    server.use(...cameraHandlers(makeCamera()));
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    renderApp('/cameras/cam1');
    const button = await screen.findByRole('button', { name: 'Copy YAML' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(write).toHaveBeenCalledWith(expect.stringContaining('host: 192.0.2.1'));
  });

  it('nudges the camera with the arrow keys when the picture has focus', async () => {
    let body: unknown;
    server.use(
      ...cameraHandlers(makeCamera()),
      http.post('/api/cameras/:id/nudge', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ pan: 0.01, tilt: 0, calibrated: false });
      }),
    );
    const user = userEvent.setup();
    renderApp('/cameras/cam1');
    const stage = await screen.findByRole('group', { name: /live picture/i });
    stage.focus();
    await user.keyboard('{ArrowLeft}');
    await waitFor(() => expect(body).toEqual({ direction: 'left', px: 40 }));
  });

  it('starts aligning a preset and shows the job at once', async () => {
    let aligned = false;
    const job = {
      id: 'job9',
      camera_id: 'cam1',
      kind: 'align' as const,
      preset_id: 'preset1',
      state: 'running' as const,
      progress: 0.1,
      message: 'Going to the preset',
      log: [],
      result: null,
      started_at: '2026-12-15T10:00:00+00:00',
      finished_at: null,
    };
    server.use(
      http.get('/api/cameras/:id/job', () => HttpResponse.json(aligned ? job : null)),
      ...cameraHandlers(makeCamera({ presets: [makePreset({ references: 1 })] })),
      http.post('/api/presets/:id/align', () => {
        aligned = true;
        return HttpResponse.json(job);
      }),
      http.get('/api/presets/:id', () => HttpResponse.json(makePresetDetail())),
    );
    const user = userEvent.setup();
    renderApp('/cameras/cam1');
    await user.click(await screen.findByRole('button', { name: 'Go to Gate and align' }));
    expect(aligned).toBe(true);
    expect(await screen.findByRole('region', { name: 'Alignment job' })).toHaveTextContent(
      'Going to the preset',
    );
  });
});

describe('virtual presets', () => {
  const virtual = (presets = [makePreset({ kind: 'virtual', token: 'vp1' })]) =>
    makeCamera({
      adapter_type: 'gwell_yoosee_e27',
      driver: 'gwell_yoosee_e27',
      driver_label: 'Gwell E27 bulb',
      presets_mode: 'virtual',
      presets,
    });

  it('saves the current view as a preset and opens its studio', async () => {
    let body: unknown;
    server.use(
      ...cameraHandlers(virtual([])),
      http.post('/api/cameras/:id/presets', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(makePresetDetail({ id: 'new1', name: 'Porch', kind: 'virtual' }), {
          status: 201,
        });
      }),
      http.get('/api/presets/:id', () => HttpResponse.json(makePresetDetail({ id: 'new1', name: 'Porch' }))),
    );
    const user = userEvent.setup();
    const { router } = renderApp('/cameras/cam1');
    await user.click(await screen.findByRole('button', { name: /save current view as preset/i }));
    await user.type(screen.getByLabelText('Preset name'), 'Porch');
    await user.click(screen.getByRole('button', { name: 'Save and open studio' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/presets/new1'));
    expect(body).toEqual({ name: 'Porch' });
  });

  it('renames and deletes a virtual preset from its menu', async () => {
    const calls: string[] = [];
    server.use(
      ...cameraHandlers(virtual()),
      http.patch('/api/presets/:id', async ({ request }) => {
        calls.push(`rename ${JSON.stringify(await request.json())}`);
        return HttpResponse.json(makePresetDetail({ name: 'Porch', kind: 'virtual' }));
      }),
      http.delete('/api/presets/:id', () => {
        calls.push('delete');
        return HttpResponse.json(virtual([]));
      }),
    );
    const user = userEvent.setup();
    renderApp('/cameras/cam1');
    await user.click(await screen.findByRole('button', { name: 'More actions for Gate' }));
    await user.click(await screen.findByRole('menuitem', { name: /rename/i }));
    const input = screen.getByLabelText('Preset name');
    await user.clear(input);
    await user.type(input, 'Porch');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls).toEqual(['rename {"name":"Porch"}']));

    await user.click(await screen.findByRole('button', { name: /More actions for/ }));
    await user.click(await screen.findByRole('menuitem', { name: /delete/i }));
    await user.click(await screen.findByRole('button', { name: 'Delete preset' }));
    await waitFor(() => expect(calls).toContain('delete'));
  });

  it('offers no rename or delete for native presets', async () => {
    server.use(...cameraHandlers(makeCamera({ presets: [makePreset()] })));
    const user = userEvent.setup();
    renderApp('/cameras/cam1');
    await user.click(await screen.findByRole('button', { name: 'More actions for Gate' }));
    expect(await screen.findByRole('menuitem', { name: /go to preset only/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /rename/i })).not.toBeInTheDocument();
  });
});
