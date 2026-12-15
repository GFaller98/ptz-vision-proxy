import { describe, expect, it } from 'vitest';

import { applyCells, pointToMaster, sameCells, toDisplay, toMaster } from '../studio-geometry';

const frame = { width: 1280, height: 720 };

describe('studio geometry', () => {
  it('draws main-space boxes shifted by the sample offset and converts edits back', () => {
    const box = { x: 0.4, y: 0.4, w: 0.1, h: 0.1 };
    const shown = toDisplay(box, frame, [128, -72]);
    expect(shown.x).toBeCloseTo(0.5);
    expect(shown.y).toBeCloseTo(0.3);
    const back = toMaster(shown, frame, [128, -72]);
    expect(back.x).toBeCloseTo(0.4);
    expect(back.y).toBeCloseTo(0.4);
  });

  it('keeps converted boxes inside the picture and within the size limits', () => {
    const back = toMaster({ x: 0.95, y: -0.1, w: 0.9, h: 0.001 }, frame, [0, 0]);
    expect(back.w).toBe(0.6);
    expect(back.h).toBe(0.02);
    expect(back.x).toBeCloseTo(0.4);
    expect(back.y).toBe(0);
  });

  it('maps a click to main space', () => {
    const point = pointToMaster({ x: 0.5, y: 0.5 }, frame, [128, -72]);
    expect(point.x).toBeCloseTo(0.4);
    expect(point.y).toBeCloseTo(0.6);
  });

  it('paints and erases cells as sorted lists', () => {
    expect(applyCells([5, 1], [3, 1], true)).toEqual([1, 3, 5]);
    expect(applyCells([1, 3, 5], [3], false)).toEqual([1, 5]);
    expect(sameCells([3, 1], [1, 3])).toBe(true);
  });
});
