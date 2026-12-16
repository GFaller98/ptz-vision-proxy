import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { cameraHandlers } from '@/features/camera/__tests__/handlers';
import { renderApp } from '@/test/app';
import { makeCamera } from '@/test/fixtures';
import { server } from '@/test/server';

import { buildPatch, valuesFromCamera } from '../settings-model';

// The whole app renders here and route chunks load lazily; the first screen can take over a second in CI.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

const tapo = makeCamera({
  adapter_type: 'tplink_tapo',
  driver: 'tplink_tapo',
  driver_label: 'TP-Link Tapo',
  stream_url: 'rtsp://admin:***@192.0.2.10:554/stream1',
});

describe('buildPatch', () => {
  it('sends only changed fields and keeps empty secrets out', () => {
    const baseline = valuesFromCamera(tapo);
    const values = { ...baseline, tolerance_px: 3, max_offset_pct: 20, onvif_password: '' };
    expect(buildPatch(values, baseline, false)).toEqual({ tolerance_px: 3, max_offset_fraction: 0.2 });
  });

  it('sends a typed password and trims text', () => {
    const baseline = valuesFromCamera(tapo);
    const values = { ...baseline, name: '  Gate  ', onvif_password: 'PASSWORD' };
    expect(buildPatch(values, baseline, false)).toEqual({ name: 'Gate', onvif_password: 'PASSWORD' });
  });

  it('never sends connection fields for a simulated camera', () => {
    const camera = makeCamera();
    const baseline = valuesFromCamera(camera);
    expect(buildPatch({ ...baseline, onvif_host: '192.0.2.99' }, baseline, true)).toEqual({});
  });
});

describe('settings page', () => {
  it('saves only the dirty fields and keeps the stored password', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      ...cameraHandlers(tapo),
      http.patch('/api/cameras/:id', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ camera: { ...tapo, name: 'Side gate' }, warnings: [] });
      }),
    );
    const user = userEvent.setup();
    renderApp('/cameras/cam1/settings');
    const name = await screen.findByLabelText(/^Name/);
    await user.clear(name);
    await user.type(name, 'Side gate');
    expect(screen.getByText('1 unsaved change')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(body).toEqual({ name: 'Side gate' }));
    expect(body).not.toHaveProperty('onvif_password');
    expect(await screen.findByText('All changes saved')).toBeInTheDocument();
  });

  it('shows a 409 on the name field', async () => {
    server.use(
      ...cameraHandlers(tapo),
      http.patch('/api/cameras/:id', () =>
        HttpResponse.json({ detail: 'Another camera already uses that name or proxy port' }, { status: 409 }),
      ),
    );
    const user = userEvent.setup();
    renderApp('/cameras/cam1/settings');
    const name = await screen.findByLabelText(/^Name/);
    await user.clear(name);
    await user.type(name, 'Back yard');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(
      await screen.findAllByText('Another camera already uses that name or proxy port'),
    ).not.toHaveLength(0);
    expect(name).toHaveAttribute('aria-invalid', 'true');
  });

  it('asks before leaving with unsaved changes', async () => {
    server.use(...cameraHandlers(tapo));
    const user = userEvent.setup();
    renderApp('/cameras/cam1/settings');
    const name = await screen.findByLabelText(/^Name/);
    await user.type(name, ' 2');
    await user.click(screen.getByRole('link', { name: 'Overview' }));
    expect(await screen.findByText('Leave without saving?')).toBeInTheDocument();
  });

  it('deletes the camera after typing its name', async () => {
    let deleted = false;
    server.use(
      ...cameraHandlers(tapo),
      http.delete('/api/cameras/:id', () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    const { router } = renderApp('/cameras/cam1/settings');
    await user.click(await screen.findByRole('button', { name: /delete camera/i }));
    const confirm = screen.getByRole('button', { name: 'Delete camera' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText(/to confirm/), 'Front gate');
    await user.click(confirm);
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(deleted).toBe(true);
  });
});
