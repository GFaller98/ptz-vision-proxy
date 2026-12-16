import { describe, expect, it } from 'vitest';

import type { ActivityEvent } from '../types';
import { mergeNewest } from './events';

const event = (id: string) => ({ id, message: id }) as unknown as ActivityEvent;

describe('mergeNewest', () => {
  const old = {
    pages: [
      [event('5'), event('4')],
      [event('3'), event('2')],
    ],
    pageParams: [undefined, '4'],
  };

  it('puts new rows on top and keeps older pages as they are', () => {
    const merged = mergeNewest(old, [event('7'), event('6'), event('5'), event('4')]);
    expect(merged?.pages[0]?.map((e) => e.id)).toEqual(['7', '6', '5', '4']);
    expect(merged?.pages[1]).toBe(old.pages[1]);
  });

  it('returns the same data when nothing is new', () => {
    expect(mergeNewest(old, [event('5'), event('4')])).toBe(old);
  });

  it('starts over when the newest page does not overlap the loaded rows', () => {
    const merged = mergeNewest(old, [event('9'), event('8')]);
    expect(merged).toEqual({ pages: [[event('9'), event('8')]], pageParams: [undefined] });
  });
});
