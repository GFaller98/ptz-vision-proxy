/**
 * Abort-aware semaphore. Caps how many expensive requests one browser tab has in flight: camera pictures
 * (each one may decode an RTSP frame on the server) and alignment checks (feature matching).
 */
export class Limiter {
  private active = 0;
  private readonly waiting: { start: () => void; reject: (reason: unknown) => void; signal?: AbortSignal }[] =
    [];

  readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  get inFlight(): number {
    return this.active;
  }

  get queued(): number {
    return this.waiting.length;
  }

  /** Runs `task` when a slot is free. An abort while queued rejects without ever starting it. */
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    if (this.active < this.max) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry = {
        signal,
        reject,
        start: () => {
          signal?.removeEventListener('abort', onAbort);
          this.active += 1;
          resolve();
        },
      };
      const onAbort = () => {
        const index = this.waiting.indexOf(entry);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(abortReason(signal));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(entry);
    });
  }

  private release(): void {
    this.active -= 1;
    this.waiting.shift()?.start();
  }
}

function abortReason(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('Aborted', 'AbortError');
}

export const limiter = {
  /** Camera pictures: at most 3 at once per tab. */
  snapshot: new Limiter(3),
  /** Alignment readouts: one at a time per tab. */
  alignment: new Limiter(1),
};
