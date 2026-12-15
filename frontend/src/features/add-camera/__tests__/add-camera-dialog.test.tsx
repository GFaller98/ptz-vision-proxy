import { QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { CameraCreate, DetectRequest } from '@/api/types';
import { TooltipProvider } from '@/components/ui/tooltip';
import { makeCamera } from '@/test/fixtures';
import { createTestQueryClient } from '@/test/render';
import { server } from '@/test/server';

import { AddCameraDialog } from '../add-camera-dialog';
import { addCameraHandlers } from './handlers';
import { gwellAmbiguous, xiongmaiDetected } from './fixtures';

function Harness({ defaultDriver }: { defaultDriver?: string }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <AddCameraDialog open={open} onOpenChange={setOpen} defaultDriver={defaultDriver} />
    </>
  );
}

function renderDialog({ defaultDriver }: { defaultDriver?: string } = {}) {
  server.use(...addCameraHandlers);
  const queryClient = createTestQueryClient();
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const index = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => <Harness defaultDriver={defaultDriver} />,
  });
  const camera = createRoute({
    getParentRoute: () => rootRoute,
    path: '/cameras/$cameraId',
    component: () => <p>Camera page</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([index, camera]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const user = userEvent.setup();
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { user, router, queryClient, ...utils };
}

async function pickModel(user: ReturnType<typeof userEvent.setup>, search: string, option: RegExp) {
  await user.click(await screen.findByRole('combobox', { name: 'Model' }));
  await user.type(screen.getByPlaceholderText(/Search brand or model/), search);
  await user.click(await screen.findByRole('option', { name: option }));
}

const field = (name: string | RegExp) => screen.getByLabelText(name, { selector: 'input' });

describe('AddCameraDialog', () => {
  it('detects a camera, picks the strong match and fills only the untouched fields', async () => {
    let request: DetectRequest | undefined;
    server.use(
      http.post('/api/cameras/detect', async ({ request: r }) => {
        request = (await r.json()) as DetectRequest;
        return HttpResponse.json(xiongmaiDetected);
      }),
    );
    const { user } = renderDialog();
    const address = await screen.findByLabelText('Camera address');
    await user.type(address, '192.0.2.60');
    await user.click(screen.getByRole('button', { name: /Add the camera account/ }));
    await user.type(field('Username'), 'admin');
    await user.type(field('Password'), 'PASSWORD');
    await user.type(field('ONVIF port'), '8000'); // typed by the user before detecting
    await user.click(screen.getByRole('button', { name: 'Detect' }));

    const card = await screen.findByRole('radio', { name: /XiongMai \(iCSee\) A28b/ });
    expect(card).toHaveAttribute('aria-checked', 'true');
    expect(within(card).getByText('Strong match')).toBeInTheDocument();
    expect(request).toEqual({ host: '192.0.2.60', username: 'admin', password: 'PASSWORD', port: 8000 });

    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('XiongMai (iCSee) A28b');
    expect(field('ONVIF port')).toHaveValue('8000'); // kept
    expect(field(/RTSP stream URL/)).toHaveValue('rtsp://192.0.2.60:554/cam/realmonitor?channel=0&subtype=0');
    expect(screen.getByText('Detected')).toBeInTheDocument();
    expect(field('Proxy port')).toHaveValue('2002'); // first free port after 2000 and 2001
  });

  it('lets the user choose between look-alike candidates', async () => {
    server.use(http.post('/api/cameras/detect', () => HttpResponse.json(gwellAmbiguous)));
    const { user } = renderDialog();
    await user.type(await screen.findByLabelText('Camera address'), '192.0.2.30{Enter}');
    expect(await screen.findByText('Pick the model that matches')).toBeInTheDocument();
    const bulb = screen.getByRole('radio', { name: /E27 bulb/ });
    expect(bulb).toHaveAttribute('aria-checked', 'false');
    await user.click(bulb);
    expect(bulb).toHaveAttribute('aria-checked', 'true');
    expect(field('ONVIF port')).toHaveValue('5000');
    // Gwell RTSP cannot be read directly: no stream field, the go2rtc helper is open instead.
    expect(screen.queryByLabelText(/RTSP stream URL/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Frigate host')).toBeVisible();
  });

  it('shows why a detection was refused', async () => {
    server.use(
      http.post('/api/cameras/detect', () =>
        HttpResponse.json(
          { detail: 'That address cannot be a camera (loopback, multicast or reserved)' },
          { status: 422 },
        ),
      ),
    );
    const { user } = renderDialog();
    await user.type(await screen.findByLabelText('Camera address'), '127.0.0.1{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('loopback');
  });

  it('keeps a typed port when the model changes and follows the model otherwise', async () => {
    const { user } = renderDialog();
    await user.type(await screen.findByLabelText('Camera address'), '192.0.2.40');
    await pickModel(user, 'tapo', /TP-Link Tapo/);
    expect(field('ONVIF port')).toHaveValue('2020');
    expect(field(/RTSP stream URL/)).toHaveValue('rtsp://192.0.2.40:554/stream1');
    expect(screen.getByText('TP-Link uses 2020')).toBeInTheDocument();

    await pickModel(user, 'icsee', /XiongMai/);
    expect(field('ONVIF port')).toHaveValue('8899'); // untouched: follows the model
    expect(field(/RTSP stream URL/)).toHaveValue('rtsp://192.0.2.40:554/cam/realmonitor?channel=0&subtype=0');

    await user.clear(field('ONVIF port'));
    await user.type(field('ONVIF port'), '8999');
    await pickModel(user, 'tapo', /TP-Link Tapo/);
    expect(field('ONVIF port')).toHaveValue('8999');
  });

  it('finds models by brand and model aliases', async () => {
    const { user } = renderDialog();
    await user.click(await screen.findByRole('combobox', { name: 'Model' }));
    const search = screen.getByPlaceholderText(/Search brand or model/);
    for (const [query, expected] of [
      ['icsee', /XiongMai/],
      ['xm535', /XiongMai/],
      ['bulb', /E27 bulb/],
      ['yoosee', /A28b and single-lens/],
      ['simul', /Simulated camera/],
    ] as const) {
      await user.clear(search);
      await user.type(search, query);
      expect(screen.getByRole('option', { name: expected })).toBeInTheDocument();
    }
    await user.clear(search);
    await user.type(search, 'bulb');
    expect(screen.queryByRole('option', { name: /Tapo/ })).not.toBeInTheDocument();
  });

  it('shows validation messages only after the first save attempt', async () => {
    const { user } = renderDialog();
    await screen.findByLabelText('Camera address');
    expect(screen.queryByText('Give the camera a name')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add camera' }));
    expect(await screen.findByText('Pick the camera model')).toBeInTheDocument();
    expect(screen.getByText('Give the camera a name')).toBeInTheDocument();

    await pickModel(user, 'tapo', /TP-Link Tapo/);
    expect(await screen.findByText('Enter the camera address')).toBeInTheDocument();
    expect(screen.getByText('Enter the camera account')).toBeInTheDocument();
    expect(
      screen.getByText('Give a stream URL or a snapshot URL so the app can see the camera'),
    ).toBeInTheDocument();
    await user.type(field('Snapshot URL'), 'ftp://192.0.2.9/x.jpg');
    expect(await screen.findByText('The snapshot URL starts with http:// or https://')).toBeInTheDocument();
  });

  it('saves a camera with the account in the stream URL and opens its page', async () => {
    let body: CameraCreate | undefined;
    server.use(
      http.post('/api/cameras', async ({ request }) => {
        body = (await request.json()) as CameraCreate;
        return HttpResponse.json(
          {
            camera: makeCamera({ id: 'cam9', name: 'Garden' }),
            warnings: ['Proxy port 2002 is not published'],
          },
          { status: 201 },
        );
      }),
    );
    const { user, router } = renderDialog();
    await user.type(await screen.findByLabelText('Camera address'), '192.0.2.40');
    await pickModel(user, 'tapo', /TP-Link Tapo/);
    await user.type(field('Username'), 'admin');
    await user.type(field('Password'), 'p@ss word');
    await user.type(field('Name'), 'Garden');
    await user.click(screen.getByRole('button', { name: 'Add camera' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/cameras/cam9'));
    expect(body).toEqual({
      adapter_type: 'tplink_tapo',
      name: 'Garden',
      onvif_host: '192.0.2.40',
      onvif_port: 2020,
      onvif_username: 'admin',
      onvif_password: 'p@ss word',
      stream_url: 'rtsp://admin:p%40ss%20word@192.0.2.40:554/stream1',
      snapshot_url: '',
      proxy_port: 2002,
      settle_min_seconds: null,
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('maps a 409 to the name and proxy port fields', async () => {
    server.use(
      http.post('/api/cameras', () =>
        HttpResponse.json({ detail: 'Another camera already uses that name or proxy port' }, { status: 409 }),
      ),
    );
    const { user } = renderDialog({ defaultDriver: 'simulation' });
    expect(await screen.findByText('Simulated camera', { selector: 'p' })).toBeInTheDocument();
    await user.type(field('Name'), 'Front gate');
    await user.click(screen.getByRole('button', { name: 'Add camera' }));
    const name = field('Name');
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    expect(field('Proxy port')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('Another camera already uses that name or proxy port')).toHaveLength(2);
    await user.type(name, ' 2');
    expect(name).not.toHaveAttribute('aria-invalid');
  });

  it('tests the connection and offers to save anyway when it fails', async () => {
    server.use(
      http.post('/api/cameras/test', () =>
        HttpResponse.json({
          onvif: { ok: true, message: 'Connected. 3 preset(s) found.', presets: ['a'], capabilities: null },
          image: {
            ok: false,
            message: 'Could not get a picture: timeout',
            width: null,
            height: null,
            preview: null,
          },
        }),
      ),
    );
    const { user } = renderDialog();
    await user.type(await screen.findByLabelText('Camera address'), '192.0.2.40');
    await pickModel(user, 'tapo', /TP-Link Tapo/);
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('Could not get a picture: timeout')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add anyway' })).toBeInTheDocument();
    await user.type(field('Name'), 'x');
    expect(screen.getByRole('button', { name: 'Add anyway' })).toBeInTheDocument(); // the name is not tested
    await user.type(field('ONVIF port'), '1');
    expect(screen.getByText('Changed since this test.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add camera' })).toBeInTheDocument();
  });

  it('aborts a running detection when the dialog closes', async () => {
    const aborted = vi.fn();
    server.use(
      http.post('/api/cameras/detect', async ({ request }) => {
        request.signal.addEventListener('abort', aborted);
        await delay('infinite');
        return HttpResponse.json(xiongmaiDetected);
      }),
    );
    const { user } = renderDialog();
    await user.type(await screen.findByLabelText('Camera address'), '192.0.2.60{Enter}');
    expect(
      await screen.findByText(/Checking ONVIF ports 2020, 5000, 8899, 80, 8000, 8080/),
    ).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(aborted).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByLabelText('Camera address')).toHaveValue(''); // nothing kept, credentials included
  });

  it('scrolls the model list with the wheel inside the dialog', async () => {
    const { user } = renderDialog();
    await user.click(await screen.findByRole('combobox', { name: 'Model' }));
    const list = document.querySelector<HTMLElement>('[data-slot=command-list]');
    expect(list).not.toBeNull();
    // The list is portaled outside the dialog, where the dialog's scroll lock would swallow the wheel.
    expect(screen.getByRole('dialog', { name: 'Add camera' }).contains(list)).toBe(false);
    const reachedDocument = vi.fn();
    document.addEventListener('wheel', reachedDocument);
    document.addEventListener('touchmove', reachedDocument);
    try {
      const wheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
      list!.dispatchEvent(wheel);
      const touch = new Event('touchmove', { bubbles: true, cancelable: true });
      list!.dispatchEvent(touch);
      expect(reachedDocument).not.toHaveBeenCalled();
      expect(wheel.defaultPrevented).toBe(false);
      expect(touch.defaultPrevented).toBe(false);
    } finally {
      document.removeEventListener('wheel', reachedDocument);
      document.removeEventListener('touchmove', reachedDocument);
    }
    expect(list!.className).toContain('overscroll-contain');
    expect(list!.className).toContain('min-h-0');
    expect(list!.className).toContain('overflow-y-auto');
  });
});
