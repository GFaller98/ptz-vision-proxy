import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderWithClient } from '@/test/render';
import { server } from '@/test/server';

import { FreshnessBadge } from './freshness-badge';
import { SnapshotImage } from './snapshot-image';

const jpeg = () =>
  HttpResponse.arrayBuffer(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer, {
    headers: { 'Content-Type': 'image/jpeg' },
  });

function sequence(...steps: ('ok' | 'fail')[]) {
  let call = 0;
  return http.get('/api/cameras/:id/snapshot', () => {
    const step = steps[Math.min(call, steps.length - 1)];
    call += 1;
    return step === 'ok' ? jpeg() : HttpResponse.json({ detail: 'Could not get a picture' }, { status: 502 });
  });
}

describe('SnapshotImage', () => {
  it('shows a skeleton, never an empty box, before the first picture', async () => {
    server.use(sequence('ok'));
    renderWithClient(<SnapshotImage cameraId="cam1" width={640} intervalMs={false} />);
    expect(screen.getByRole('status', { name: 'Loading picture' })).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'Live camera picture' })).toBeInTheDocument();
  });

  it('keeps the last good picture when a poll fails, then swaps in the next one', async () => {
    server.use(sequence('ok', 'fail', 'fail', 'fail', 'ok'));
    const { queryClient } = renderWithClient(
      <SnapshotImage cameraId="cam1" width={640} intervalMs={false} />,
    );
    const image = await screen.findByRole('img', { name: 'Live camera picture' });
    const first = image.getAttribute('src');
    expect(first).toMatch(/^blob:/);

    await queryClient.refetchQueries({ queryKey: ['snapshot', 'cam1'] });
    await waitFor(() => expect(queryClient.getQueryState(['snapshot', 'cam1', 640])?.status).toBe('error'));
    // Still the old frame: no blank, no error panel.
    expect(screen.getByRole('img', { name: 'Live camera picture' })).toHaveAttribute('src', first);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await queryClient.refetchQueries({ queryKey: ['snapshot', 'cam1'] }); // fail (retry exhausted earlier)
    await queryClient.refetchQueries({ queryKey: ['snapshot', 'cam1'] }); // fail
    await queryClient.refetchQueries({ queryKey: ['snapshot', 'cam1'] }); // ok
    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Live camera picture' }).getAttribute('src')).not.toBe(first),
    );
    // The replaced picture's object URL was released.
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(first);
  });

  it('shows the error state with a retry when no picture ever arrived', async () => {
    server.use(sequence('fail'));
    renderWithClient(<SnapshotImage cameraId="cam1" width={640} intervalMs={5000} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No picture from the camera');
    expect(screen.getByRole('button', { name: /retry now/i })).toBeInTheDocument();
  });

  it('revokes the picture on unmount', async () => {
    server.use(sequence('ok'));
    const { unmount } = renderWithClient(<SnapshotImage cameraId="cam1" width={640} intervalMs={false} />);
    const src = (await screen.findByRole('img', { name: 'Live camera picture' })).getAttribute('src');
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(src);
  });
});

describe('FreshnessBadge', () => {
  it('reads "just now" for a fresh picture and turns amber when stale', () => {
    const { rerender } = renderWithClient(<FreshnessBadge updatedAt={Date.now()} intervalMs={5000} />);
    expect(screen.getByText('just now')).toBeInTheDocument();
    rerender(<FreshnessBadge updatedAt={Date.now() - 5 * 60_000} intervalMs={5000} />);
    const badge = screen.getByText(/Picture from/);
    expect(badge.closest('[data-stale]')).not.toBeNull();
  });
});
