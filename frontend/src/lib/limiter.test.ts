import { describe, expect, it } from 'vitest';

import { Limiter } from './limiter';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Limiter', () => {
  it('runs at most `max` tasks at once and starts queued ones in order', async () => {
    const limiter = new Limiter(2);
    const started: number[] = [];
    const release: (() => void)[] = [];
    const task = (n: number) =>
      limiter.run(
        () =>
          new Promise<number>((resolve) => {
            started.push(n);
            release[n] = () => resolve(n);
          }),
      );
    const all = [task(0), task(1), task(2), task(3)];
    await tick();
    expect(started).toEqual([0, 1]);
    expect(limiter.queued).toBe(2);
    release[0]?.();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    release[1]?.();
    release[2]?.();
    await tick();
    release[3]?.();
    await expect(Promise.all(all)).resolves.toEqual([0, 1, 2, 3]);
    expect(limiter.inFlight).toBe(0);
  });

  it('drops a queued task when its request is aborted', async () => {
    const limiter = new Limiter(1);
    let finishFirst: () => void = () => {};
    const first = limiter.run(() => new Promise<void>((resolve) => (finishFirst = resolve)));
    const controller = new AbortController();
    let ran = false;
    const second = limiter.run(async () => {
      ran = true;
    }, controller.signal);
    controller.abort();
    await expect(second).rejects.toBeDefined();
    finishFirst();
    await first;
    expect(ran).toBe(false);
    expect(limiter.queued).toBe(0);
  });
});
