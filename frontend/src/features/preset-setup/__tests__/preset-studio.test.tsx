import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderApp } from '@/test/app';
import { server } from '@/test/server';

import { DEAD_ZONE_DEBOUNCE_MS } from '../use-dead-zones';
import { makeCapture, makeLandmark, makeReference, slotsFor, studioPreset, studioServer } from './handlers';

// The stage is 1280 x 720 CSS px at the origin, so client px = source px and normalized = px / size.
const STAGE = { left: 0, top: 0, width: 1280, height: 720 };

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    ...STAGE,
    x: 0,
    y: 0,
    right: STAGE.width,
    bottom: STAGE.height,
    toJSON: () => ({}),
  } as DOMRect);
});
afterEach(() => vi.useRealTimers());

function stage() {
  return screen.getByRole('application', { name: /live picture|saved/i });
}

async function openStudio(url = '/presets/preset1') {
  const result = renderApp(url);
  await screen.findByRole('heading', { name: 'Gate' });
  return result;
}

function click(element: Element, x: number, y: number) {
  fireEvent.pointerDown(element, { clientX: x, clientY: y, button: 0, pointerId: 1 });
  fireEvent.pointerUp(element, { clientX: x, clientY: y, button: 0, pointerId: 1 });
}

describe('preset studio', () => {
  it('groups samples by lighting state and shows what is missing or waiting for review', async () => {
    const references = [
      makeReference(),
      makeReference({ id: 'ref-day2', label: 'Daylight 2', is_master: false }),
      makeReference({
        id: 'ref-ir',
        label: 'Night (infrared)',
        is_master: false,
        state: 'night_ir',
        status: 'suggested',
      }),
    ];
    server.use(...studioServer(studioPreset({ reference_list: references })).handlers);
    await openStudio();

    const day = screen.getByRole('region', { name: 'Daylight' });
    expect(within(day).getByText('2 saved')).toBeInTheDocument();
    const lamps = screen.getByRole('region', { name: 'Night (lamps)' });
    expect(within(lamps).getByText('Missing')).toBeInTheDocument();
    expect(within(lamps).getByText(/turn the outdoor lamps on/)).toBeInTheDocument();
    const ir = screen.getByRole('region', { name: 'Night (infrared)' });
    expect(within(ir).getByText('1 to review')).toBeInTheDocument();
    expect(within(ir).getByRole('button', { name: 'Approve Night (infrared)' })).toBeInTheDocument();
  });

  it('approves and discards suggested samples inline', async () => {
    const references = [
      makeReference(),
      makeReference({
        id: 'ref-ir',
        label: 'Night (infrared)',
        is_master: false,
        state: 'night_ir',
        status: 'suggested',
      }),
    ];
    const fake = studioServer(studioPreset({ reference_list: references }));
    server.use(...fake.handlers);
    const user = userEvent.setup();
    await openStudio();

    await user.click(screen.getByRole('button', { name: 'Approve Night (infrared)' }));
    await waitFor(() => expect(fake.sent('PATCH', '/references/ref-ir')).toHaveLength(1));
    expect(fake.sent('PATCH', '/references/ref-ir')[0]?.body).toEqual({ status: 'active' });

    await user.click(screen.getByRole('button', { name: 'Discard Night (infrared)' }));
    await waitFor(() => expect(fake.sent('DELETE', '/references/ref-ir')).toHaveLength(1));
  });

  it('makes a sample the main one from its menu', async () => {
    const references = [
      makeReference(),
      makeReference({ id: 'ref-day2', label: 'Daylight 2', is_master: false, offset: [8, 2] }),
    ];
    const fake = studioServer(studioPreset({ reference_list: references }));
    server.use(...fake.handlers);
    const user = userEvent.setup();
    await openStudio();

    await user.click(screen.getByRole('button', { name: 'Actions for Daylight 2' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Make main' }));
    await waitFor(() => expect(fake.sent('PATCH', '/references/ref-day2')).toHaveLength(1));
    expect(fake.sent('PATCH', '/references/ref-day2')[0]?.body).toEqual({ is_master: true });
  });

  it('saves the view in one click with the estimated offset and no dialog', async () => {
    const fake = studioServer(studioPreset());
    server.use(...fake.handlers);
    const user = userEvent.setup();
    await openStudio();

    await user.click(screen.getByRole('button', { name: /save this view/i }));
    await waitFor(() => expect(fake.sent('POST', '/references')).toHaveLength(1));
    expect(fake.sent('POST', '/references')[0]?.body).toEqual({
      capture_id: 'cap1',
      offset_x: 12,
      offset_y: -4,
      state: null,
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('asks for an alignment check instead of saving when the estimate is not confident', async () => {
    const capture = makeCapture({
      estimate: {
        ok: false,
        dx: 30,
        dy: 5,
        confidence: 0.2,
        method: 'rough whole-image guess',
        reason: 'x',
        reference_id: 'ref-day',
      },
      lighting: {
        brightness: 120,
        saturation: 3,
        infrared: true,
        label: 'Night (infrared)',
        state: 'night_ir',
        borderline: false,
      },
    });
    const fake = studioServer(studioPreset(), { capture });
    server.use(...fake.handlers);
    const user = userEvent.setup();
    await openStudio();

    await user.click(screen.getByRole('button', { name: /save this view/i }));
    expect(
      await screen.findByText(/check the alignment of this night \(infrared\) sample/i),
    ).toBeInTheDocument();
    expect(fake.sent('POST', '/references')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Check alignment' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/line up the new sample/i)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save sample' }));
    await waitFor(() => expect(fake.sent('POST', '/references')).toHaveLength(1));
    expect(fake.sent('POST', '/references')[0]?.body).toMatchObject({
      capture_id: 'cap1',
      offset_x: 30,
      offset_y: 5,
      state: 'night_ir',
    });
  });

  it('adds a landmark where the user clicks, in main-sample space', async () => {
    const fake = studioServer(studioPreset());
    server.use(...fake.handlers);
    await openStudio('/presets/preset1?tool=landmark');

    click(stage(), 640, 180);
    await waitFor(() => expect(fake.sent('POST', '/landmarks')).toHaveLength(1));
    expect(fake.sent('POST', '/landmarks')[0]?.body).toEqual({ x: 0.5, y: 0.25 });
  });

  it('converts a click on another sample back by that sample’s offset', async () => {
    const references = [
      makeReference(),
      makeReference({
        id: 'ref-ir',
        label: 'Night (infrared)',
        is_master: false,
        state: 'night_ir',
        offset: [128, -72],
      }),
    ];
    const fake = studioServer(
      studioPreset({ reference_list: references, lighting_slots: slotsFor(references) }),
    );
    server.use(...fake.handlers);
    await openStudio('/presets/preset1?tool=landmark&view=night_ir');

    click(screen.getByRole('application'), 640, 360);
    await waitFor(() => expect(fake.sent('POST', '/landmarks')).toHaveLength(1));
    const body = fake.sent('POST', '/landmarks')[0]?.body as { x: number; y: number };
    expect(body.x).toBeCloseTo(0.4);
    expect(body.y).toBeCloseTo(0.6);
  });

  it('saves into a lighting state the user picks instead of the detected one', async () => {
    const fake = studioServer(studioPreset());
    server.use(...fake.handlers);
    const { router } = await openStudio();

    await userEvent.click(screen.getByRole('button', { name: 'Save new views to Night (lamps)' }));
    expect(screen.getByRole('button', { name: 'Stop saving to Night (lamps)' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await waitFor(() => expect(router.state.location.search).toMatchObject({ slot: 'night_color' }));
    expect(screen.getByText(/Saving to Night \(lamps\)/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Save as Night \(lamps\)/ }));
    await waitFor(() => expect(fake.sent('POST', '/references')).toHaveLength(1));
    expect(fake.sent('POST', '/references')[0]?.body).toMatchObject({ state: 'night_color' });

    await userEvent.click(screen.getByRole('button', { name: 'Use detected' }));
    expect(await screen.findByRole('button', { name: /^Save this view/ })).toBeInTheDocument();
  });

  it('saves straight into a row with its add button, without changing the target', async () => {
    const fake = studioServer(studioPreset());
    server.use(...fake.handlers);
    await openStudio();

    await userEvent.click(screen.getByRole('button', { name: 'Add a Night (infrared) view' }));
    await waitFor(() => expect(fake.sent('POST', '/references')).toHaveLength(1));
    expect(fake.sent('POST', '/references')[0]?.body).toMatchObject({ state: 'night_ir' });
    expect(screen.getByRole('button', { name: /^Save this view/ })).toBeInTheDocument();
  });

  it('opens with the lighting state from a dashboard link chosen', async () => {
    const fake = studioServer(studioPreset());
    server.use(...fake.handlers);
    await openStudio('/presets/preset1?slot=night_ir');
    expect(screen.getByRole('button', { name: /Save as Night \(infrared\)/ })).toBeInTheDocument();
  });

  it('saves the view first when the first landmark is placed before any sample', async () => {
    const empty = studioPreset({
      reference_list: [],
      landmark_list: [],
      setup: 'needs_reference',
      frame: null,
    });
    const fake = studioServer(empty, { capture: makeCapture({ first: true }) });
    server.use(...fake.handlers);
    await openStudio('/presets/preset1?tool=landmark');

    click(stage(), 320, 360);
    await waitFor(() => expect(fake.sent('POST', '/landmarks')).toHaveLength(1));
    const order = fake.requests.map((r) => `${r.method} ${r.path.split('/').pop()}`);
    expect(order).toEqual(['POST capture', 'POST references', 'POST landmarks']);
    expect(fake.sent('POST', '/references')[0]?.body).toMatchObject({ offset_x: 0, offset_y: 0 });
    expect(await screen.findByText('Saved this view as the main sample')).toBeInTheDocument();
  });

  it('moves a landmark by dragging and sends the new box', async () => {
    const fake = studioServer(
      studioPreset({ landmark_list: [makeLandmark({ x: 0.4, y: 0.4, w: 0.1, h: 0.1 })] }),
    );
    server.use(...fake.handlers);
    await openStudio();

    const box = screen.getByRole('button', { name: /^Landmark 1:/ });
    fireEvent.pointerDown(box, { clientX: 576, clientY: 324, button: 0, pointerId: 2 });
    fireEvent.pointerMove(box, { clientX: 640, clientY: 360, button: 0, pointerId: 2 });
    fireEvent.pointerUp(box, { clientX: 640, clientY: 360, button: 0, pointerId: 2 });

    await waitFor(() => expect(fake.sent('PATCH', '/landmarks/lm1')).toHaveLength(1));
    const body = fake.sent('PATCH', '/landmarks/lm1')[0]?.body as Record<string, number>;
    expect(body.x).toBeCloseTo(0.45);
    expect(body.y).toBeCloseTo(0.45);
    expect(body.w).toBeCloseTo(0.1);
  });

  it('resizes a landmark from a corner handle', async () => {
    const fake = studioServer(
      studioPreset({ landmark_list: [makeLandmark({ x: 0.4, y: 0.4, w: 0.1, h: 0.1 })] }),
    );
    server.use(...fake.handlers);
    await openStudio();

    const box = screen.getByRole('button', { name: /^Landmark 1:/ });
    fireEvent.pointerEnter(box);
    const handle = box.querySelector('[data-handle="se"]');
    expect(handle).not.toBeNull();
    fireEvent.pointerDown(handle!, { clientX: 640, clientY: 360, button: 0, pointerId: 3 });
    fireEvent.pointerMove(box, { clientX: 704, clientY: 396, button: 0, pointerId: 3 });
    fireEvent.pointerUp(box, { clientX: 704, clientY: 396, button: 0, pointerId: 3 });

    await waitFor(() => expect(fake.sent('PATCH', '/landmarks/lm1')).toHaveLength(1));
    const body = fake.sent('PATCH', '/landmarks/lm1')[0]?.body as Record<string, number>;
    expect(body.x).toBeCloseTo(0.4);
    expect(body.w).toBeCloseTo(0.15);
    expect(body.h).toBeCloseTo(0.15);
  });

  it('paints dead zones and sends the full cell list once after the brush rests', async () => {
    const fake = studioServer(studioPreset({ ignore_cells: [100] }));
    server.use(...fake.handlers);
    await openStudio('/presets/preset1?tool=deadzone');

    vi.useFakeTimers({ shouldAdvanceTime: true });
    const canvas = stage();
    // Row 0, from the first cell to the fourth (cells are 80 x 80 px on a 1280 x 720 stage).
    fireEvent.pointerDown(canvas, { clientX: 10, clientY: 10, button: 0, pointerId: 4 });
    fireEvent.pointerMove(canvas, { clientX: 170, clientY: 10, button: 0, pointerId: 4 });
    fireEvent.pointerMove(canvas, { clientX: 250, clientY: 10, button: 0, pointerId: 4 });
    fireEvent.pointerUp(canvas, { clientX: 250, clientY: 10, button: 0, pointerId: 4 });
    expect(fake.sent('PATCH', '/presets/preset1')).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEAD_ZONE_DEBOUNCE_MS + 50);
    });
    await waitFor(() => expect(fake.sent('PATCH', '/presets/preset1')).toHaveLength(1));
    expect(fake.sent('PATCH', '/presets/preset1')[0]?.body).toEqual({ ignore_cells: [0, 1, 2, 3, 100] });
  });

  it('pre-marks the on-screen clock and ignores it in one click', async () => {
    const fake = studioServer(studioPreset({ overlay_cells: [0, 1, 2] }));
    server.use(...fake.handlers);
    const user = userEvent.setup();
    const { container } = await openStudio('/presets/preset1?tool=deadzone');

    await waitFor(() =>
      expect(container.ownerDocument.querySelectorAll('[data-clock-cell]')).toHaveLength(3),
    );
    await user.click(screen.getByRole('button', { name: 'Ignore the clock' }));
    await waitFor(() => expect(fake.sent('PATCH', '/presets/preset1')).toHaveLength(1), { timeout: 2000 });
    expect(fake.sent('PATCH', '/presets/preset1')[0]?.body).toEqual({ ignore_cells: [0, 1, 2] });
  });

  it('keeps the landmark list in sync with the canvas', async () => {
    const fake = studioServer(
      studioPreset({
        landmark_list: [
          makeLandmark(),
          makeLandmark({ id: 'lm2', label: 'Gate post', badge: 'red', reason: 'Not enough detail here' }),
        ],
      }),
    );
    server.use(...fake.handlers);
    const user = userEvent.setup();
    await openStudio('/presets/preset1?tab=landmarks');

    const list = screen.getByRole('list', { name: 'Landmarks' });
    expect(within(list).getByText('Gate post')).toBeInTheDocument();
    expect(within(list).getByText('Not enough detail here')).toBeInTheDocument();
    fireEvent.pointerEnter(list.querySelector('[data-landmark-row="lm2"]')!);
    // Hovering the row shows the box's details on the canvas.
    expect(await screen.findAllByText('Not enough detail here')).toHaveLength(2);

    await user.click(within(list).getByRole('switch', { name: 'Use landmark 2' }));
    await waitFor(() => expect(fake.sent('PATCH', '/landmarks/lm2')).toHaveLength(1));
    expect(fake.sent('PATCH', '/landmarks/lm2')[0]?.body).toEqual({ enabled: false });
  });
});
