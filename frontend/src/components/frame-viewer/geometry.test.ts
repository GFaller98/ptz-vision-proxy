import { describe, expect, it } from 'vitest';

import {
  cellAt,
  cellBox,
  cellsAlong,
  clientDeltaToSource,
  clientToNormalized,
  containSize,
  moveBox,
  offsetBox,
  resizeBox,
} from './geometry';

const rect = { left: 100, top: 50, width: 640, height: 360 };
const frame = { width: 1280, height: 720 };

describe('frame geometry', () => {
  it('converts screen points to normalized picture coordinates and clamps them', () => {
    expect(clientToNormalized(rect, 420, 230)).toEqual({ x: 0.5, y: 0.5 });
    expect(clientToNormalized(rect, 0, 0)).toEqual({ x: 0, y: 0 });
    expect(clientToNormalized(rect, 0, 0, false).x).toBeLessThan(0);
  });

  it('scales a drag on screen to source pixels', () => {
    expect(clientDeltaToSource(rect, frame, 10, -5)).toEqual({ x: 20, y: -10 });
  });

  it('fits a frame inside a box like object-fit: contain', () => {
    expect(containSize({ width: 1000, height: 1000 }, frame)).toEqual({ width: 1000, height: 562.5 });
    expect(containSize({ width: 0, height: 100 }, frame)).toEqual({ width: 0, height: 0 });
  });

  it('keeps boxes inside the frame when moving and resizing', () => {
    const box = { x: 0.8, y: 0.1, w: 0.1, h: 0.1 };
    expect(moveBox(box, 0.5, -0.5)).toEqual({ x: 0.9, y: 0, w: 0.1, h: 0.1 });
    const grown = resizeBox(box, 'se', 0.5, 0.05);
    expect(grown.x + grown.w).toBeCloseTo(1);
    expect(grown.h).toBeCloseTo(0.15);
    const tiny = resizeBox(box, 'w', 0.5, 0, { width: 0.02, height: 0.02 });
    expect(tiny.w).toBeCloseTo(0.02);
    expect(tiny.x + tiny.w).toBeCloseTo(0.9);
  });

  it('shifts master-space boxes by a sample offset in source px', () => {
    const shifted = offsetBox({ x: 0.5, y: 0.5, w: 0.1, h: 0.1 }, frame, 128, -72);
    expect(shifted.x).toBeCloseTo(0.6);
    expect(shifted.y).toBeCloseTo(0.4);
  });

  it('maps points to the 16 x 9 ignore grid used by the backend', () => {
    expect(cellAt({ x: 0, y: 0 })).toBe(0);
    expect(cellAt({ x: 0.999, y: 0.999 })).toBe(143);
    expect(cellAt({ x: 1, y: 1 })).toBe(143);
    expect(cellAt({ x: 1.2, y: 0.5 })).toBeNull();
    expect(cellBox(17)).toEqual({ x: 1 / 16, y: 1 / 9, w: 1 / 16, h: 1 / 9 });
    expect(cellsAlong({ x: 0.01, y: 0.01 }, { x: 0.99, y: 0.01 })).toEqual(
      Array.from({ length: 16 }, (_, i) => i),
    );
  });
});
