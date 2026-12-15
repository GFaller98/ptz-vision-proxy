import { describe, expect, it, vi } from 'vitest';

import { legacyHashTarget, rewriteLegacyHash } from './legacy-hash';

describe('legacy hash links', () => {
  it.each([
    ['#/camera/abc-123', '/cameras/abc-123'],
    ['#/preset/p-9', '/presets/p-9'],
    ['#/add', '/?add=1'],
    ['#/', '/'],
  ])('%s -> %s', (hash, target) => {
    expect(legacyHashTarget(hash)).toBe(target);
  });

  it('leaves other hashes alone', () => {
    expect(legacyHashTarget('')).toBeNull();
    expect(legacyHashTarget('#section')).toBeNull();
    expect(legacyHashTarget('#/unknown/thing')).toBeNull();
  });

  it('rewrites the address bar with replaceState', () => {
    const history = { state: { a: 1 }, replaceState: vi.fn() } as unknown as History;
    rewriteLegacyHash({ hash: '#/camera/c1' } as Location, history);
    expect(history.replaceState).toHaveBeenCalledWith({ a: 1 }, '', '/cameras/c1');
  });
});
