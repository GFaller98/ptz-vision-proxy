import { act, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithClient } from '@/test/render';
import { server } from '@/test/server';

import { SnapshotImage } from './snapshot-image';
import { liveVideoSupported } from './use-live-video';

class FakeSocket {
  static last: FakeSocket | null = null;
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = 0;
  binaryType = 'blob';
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
  }
}

beforeEach(() => {
  FakeSocket.last = null;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('MediaSource', { isTypeSupported: (type: string) => type.includes('avc1.640029') });
  server.use(
    http.get('/api/cameras/:id/snapshot', () =>
      HttpResponse.arrayBuffer(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer, {
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('live video', () => {
  it('is supported when the browser plays one of go2rtc’s codecs', () => {
    expect(liveVideoSupported()).toBe(true);
    vi.stubGlobal('MediaSource', { isTypeSupported: () => false });
    expect(liveVideoSupported()).toBe(false);
  });

  it('asks the relay for MSE with the codecs this browser plays, over the picture', async () => {
    renderWithClient(<SnapshotImage cameraId="cam 1" width={640} intervalMs={false} live />);
    await waitFor(() => expect(FakeSocket.last).not.toBeNull());
    const socket = FakeSocket.last as FakeSocket;
    expect(socket.url).toBe(`ws://${window.location.host}/api/cameras/cam%201/live`);
    act(() => socket.onopen?.());
    expect(JSON.parse(socket.sent[0] as string)).toEqual({ type: 'mse', value: 'avc1.640029' });
    // The picture shows while the video connects.
    expect(await screen.findByRole('img', { name: 'Live camera picture' })).toBeInTheDocument();
    expect(document.querySelector('video')).toHaveAttribute('data-live', 'connecting');
  });

  it('keeps the picture and does not retry when the camera has no live video', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderWithClient(<SnapshotImage cameraId="cam1" width={640} intervalMs={false} live />);
      await waitFor(() => expect(FakeSocket.last).not.toBeNull());
      const first = FakeSocket.last as FakeSocket;
      act(() => first.onclose?.({ code: 4404 }));
      expect(document.querySelector('video')).toHaveAttribute('data-live', 'failed');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(FakeSocket.last).toBe(first);
      expect(await screen.findByRole('img', { name: 'Live camera picture' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries after a dropped connection', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderWithClient(<SnapshotImage cameraId="cam1" width={640} intervalMs={false} live />);
      await waitFor(() => expect(FakeSocket.last).not.toBeNull());
      const first = FakeSocket.last as FakeSocket;
      act(() => first.onclose?.({ code: 1006 }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_500);
      });
      expect(FakeSocket.last).not.toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });
});
