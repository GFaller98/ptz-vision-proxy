import '@testing-library/jest-dom/vitest';

import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, vi } from 'vitest';

import { server } from './server';

// jsdom has no object URLs; give each blob a unique fake URL and record revocations.
let objectUrlCount = 0;
URL.createObjectURL = vi.fn(() => `blob:test/${++objectUrlCount}`);
URL.revokeObjectURL = vi.fn();

// jsdom never decodes pictures. A src containing "corrupt" fails, like a broken JPEG would.
Object.defineProperty(HTMLImageElement.prototype, 'decode', {
  configurable: true,
  value(this: HTMLImageElement) {
    return this.src.includes('corrupt') ? Promise.reject(new Error('decode failed')) : Promise.resolve();
  },
});

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;

window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;

// The router restores scroll positions; jsdom has no scrolling.
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;

// cmdk and Radix call these; jsdom lacks them.
Element.prototype.scrollIntoView ??= function scrollIntoView() {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};

beforeAll(() => {
  server.listen({ onUnhandledRequest: 'error' });
  // The app calls relative URLs (/api/...); Node's fetch needs an absolute one.
  const fetchWithBase = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' && input.startsWith('/') ? new URL(input, window.location.origin) : input;
    // jsdom's AbortSignal is not the one Node's fetch expects; pass the abort through a native controller.
    let signal = init?.signal ?? undefined;
    if (signal && !(signal instanceof AbortSignal)) signal = undefined;
    return fetchWithBase(url, { ...init, signal });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  localStorage.clear();
});
afterAll(() => server.close());
