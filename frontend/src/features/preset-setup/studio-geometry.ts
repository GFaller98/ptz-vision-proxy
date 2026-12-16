import { clamp, offsetBox, type Box, type Size } from '@/components/frame-viewer';
import type { Landmark, Reference } from '@/api/types';

/**
 * Landmark boxes live in main-sample space. The canvas may show the live picture or another sample, whose
 * content sits at a different place: `shift` (source px) says where the main sample's content is in the picture
 * on screen. Boxes are drawn shifted by it, and edits are shifted back before they are saved.
 */
export type Shift = readonly [number, number];

export const NO_SHIFT: Shift = [0, 0];

/** Smallest and largest box the server accepts (normalized), see MIN_LANDMARK_SIZE in references.py. */
export const MIN_BOX = 0.02;
export const MAX_BOX = 0.6;

export function boxOf(landmark: Pick<Landmark, 'x' | 'y' | 'w' | 'h'>): Box {
  return { x: landmark.x, y: landmark.y, w: landmark.w, h: landmark.h };
}

export function toDisplay(box: Box, frame: Size, shift: Shift): Box {
  return shift[0] || shift[1] ? offsetBox(box, frame, shift[0], shift[1]) : box;
}

/** Back to main-sample space, kept inside the picture. */
export function toMaster(box: Box, frame: Size, shift: Shift): Box {
  const moved = shift[0] || shift[1] ? offsetBox(box, frame, -shift[0], -shift[1]) : box;
  const w = clamp(moved.w, MIN_BOX, MAX_BOX);
  const h = clamp(moved.h, MIN_BOX, MAX_BOX);
  return { x: clamp(moved.x, 0, 1 - w), y: clamp(moved.y, 0, 1 - h), w, h };
}

/** Main-space point under a click on the canvas. */
export function pointToMaster(point: { x: number; y: number }, frame: Size, shift: Shift) {
  return {
    x: clamp(point.x - (frame.width ? shift[0] / frame.width : 0)),
    y: clamp(point.y - (frame.height ? shift[1] / frame.height : 0)),
  };
}

/** Where the main sample's content is in a saved sample: its stored offset. */
export function sampleShift(reference: Pick<Reference, 'offset'> | null | undefined): Shift {
  return reference ? [reference.offset[0], reference.offset[1]] : NO_SHIFT;
}

export function sameBox(a: Box, b: Box, epsilon = 1e-4): boolean {
  return (
    Math.abs(a.x - b.x) < epsilon &&
    Math.abs(a.y - b.y) < epsilon &&
    Math.abs(a.w - b.w) < epsilon &&
    Math.abs(a.h - b.h) < epsilon
  );
}

/** Add or remove cells from a set, returning a new sorted list. */
export function applyCells(current: readonly number[], cells: readonly number[], paint: boolean): number[] {
  const next = new Set(current);
  for (const cell of cells) {
    if (paint) next.add(cell);
    else next.delete(cell);
  }
  return [...next].sort((a, b) => a - b);
}

export function sameCells(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort((x, y) => x - y);
  const sortedB = [...b].sort((x, y) => x - y);
  return sortedA.every((value, index) => value === sortedB[index]);
}
