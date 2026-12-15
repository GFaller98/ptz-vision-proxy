import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeCamera, makeJob } from '@/test/fixtures';
import { createTestQueryClient } from '@/test/render';
import { server } from '@/test/server';

import { installJobWatcher, resetJobWatcherForTests } from './job-events';
import { useJobWatcher } from './use-job-watcher';

describe('useJobWatcher', () => {
  let uninstall: () => void = () => {};
  beforeEach(() => resetJobWatcherForTests());
  afterEach(() => uninstall());

  it('polls fast while running, then refreshes what the job changed and calls onFinished once', async () => {
    let calls = 0;
    server.use(
      http.get('/api/cameras/:id/job', () => {
        calls += 1;
        return HttpResponse.json(
          calls < 3
            ? makeJob()
            : makeJob({
                state: 'failed',
                message: 'Camera stopped answering',
                finished_at: '2026-12-15T10:01:00+00:00',
              }),
        );
      }),
    );
    const queryClient = createTestQueryClient();
    uninstall = installJobWatcher(queryClient);
    queryClient.setQueryData(['cameras', 'list'], [makeCamera()]);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const error = vi.spyOn(toast, 'error').mockImplementation(() => 'id');
    const onFinished = vi.fn();

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const started = Date.now();
    renderHook(() => useJobWatcher('cam1', { onFinished }), { wrapper });

    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1), { timeout: 4000 });
    // Three polls 700 ms apart: well under the 2.5 s idle interval.
    expect(Date.now() - started).toBeLessThan(2500);
    expect(onFinished.mock.calls[0]?.[0]).toMatchObject({ state: 'failed' });
    const keys = invalidate.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey));
    expect(keys).toEqual(
      expect.arrayContaining([
        '["cameras"]',
        '["alignment","cam1"]',
        '["snapshot","cam1"]',
        '["presets"]',
        '["events"]',
        '["frigate","cam1"]',
      ]),
    );
    expect(error).toHaveBeenCalledWith('Front gate: Camera stopped answering');

    // The finished job is not reported twice.
    await act(() => queryClient.refetchQueries({ queryKey: ['job', 'cam1'] }));
    expect(onFinished).toHaveBeenCalledTimes(1);
  });
});
