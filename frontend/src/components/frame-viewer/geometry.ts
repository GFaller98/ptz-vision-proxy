/**
 * Coordinate helpers for pictures. Three spaces:
 *
 * - normalized: 0..1 across the picture, origin top-left. The API's landmark boxes (x, y = top-left corner,
 *   w, h), click points and grid cells use it.
 * - source px: pixels of the camera frame (preset.frame width x height). Offsets (dx, dy, reference offsets)
 *   use it.
 * - client px: CSS pixels on screen, as in pointer events.
 *
 * All functions are pure so they can be tested without a DOM.
 */

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Normalized rectangle: x, y = top-left corner. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Screen rectangle of the stage, as from getBoundingClientRect(). */
export interface StageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The ignore grid the backend uses (app/vision/imaging.py). Cell index = row * 16 + col. */
export const GRID_COLS = 16;
export const GRID_ROWS = 9;

export const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export function clientToNormalized(
  rect: StageRect,
  clientX: number,
  clientY: number,
  clampToFrame = true,
): Point {
  const x = rect.width > 0 ? (clientX - rect.left) / rect.width : 0;
  const y = rect.height > 0 ? (clientY - rect.top) / rect.height : 0;
  return clampToFrame ? { x: clamp(x), y: clamp(y) } : { x, y };
}

export function normalizedToClient(rect: StageRect, point: Point): Point {
  return { x: rect.left + point.x * rect.width, y: rect.top + point.y * rect.height };
}

/** A movement on screen (client px) as a movement in source px. */
export function clientDeltaToSource(rect: StageRect, frame: Size, dx: number, dy: number): Point {
  return {
    x: rect.width > 0 ? (dx * frame.width) / rect.width : 0,
    y: rect.height > 0 ? (dy * frame.height) / rect.height : 0,
  };
}

export function sourceToNormalized(frame: Size, dx: number, dy: number): Point {
  return { x: frame.width ? dx / frame.width : 0, y: frame.height ? dy / frame.height : 0 };
}

export function normalizedToSource(frame: Size, x: number, y: number): Point {
  return { x: x * frame.width, y: y * frame.height };
}

/** Largest box with the frame's aspect ratio that fits in `container` (object-fit: contain). */
export function containSize(container: Size, frame: Size): Size {
  if (container.width <= 0 || container.height <= 0 || frame.width <= 0 || frame.height <= 0) {
    return { width: 0, height: 0 };
  }
  const scale = Math.min(container.width / frame.width, container.height / frame.height);
  return { width: frame.width * scale, height: frame.height * scale };
}

/** Moves a box by (dx, dy) normalized, keeping it inside the frame. */
export function moveBox(box: Box, dx: number, dy: number): Box {
  return { ...box, x: clamp(box.x + dx, 0, 1 - box.w), y: clamp(box.y + dy, 0, 1 - box.h) };
}

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/**
 * Resizes a box by dragging one handle by (dx, dy) normalized. The opposite edge stays put, the box never
 * leaves the frame and never gets smaller than `min` (normalized width and height).
 */
export function resizeBox(
  box: Box,
  handle: Handle,
  dx: number,
  dy: number,
  min: Size = { width: 0.02, height: 0.02 },
): Box {
  let left = box.x;
  let top = box.y;
  let right = box.x + box.w;
  let bottom = box.y + box.h;
  if (handle.includes('w')) left = clamp(left + dx, 0, right - min.width);
  if (handle.includes('e')) right = clamp(right + dx, left + min.width, 1);
  if (handle.includes('n')) top = clamp(top + dy, 0, bottom - min.height);
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + min.height, 1);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** Shifts a box by an offset in source px (e.g. a master-space landmark drawn over a sample or the live view). */
export function offsetBox(box: Box, frame: Size, dx: number, dy: number): Box {
  const shift = sourceToNormalized(frame, dx, dy);
  return { ...box, x: box.x + shift.x, y: box.y + shift.y };
}

/** Grid cell under a normalized point, or null outside the frame. */
export function cellAt(point: Point, cols = GRID_COLS, rows = GRID_ROWS): number | null {
  if (point.x < 0 || point.y < 0 || point.x > 1 || point.y > 1) return null;
  const col = Math.min(cols - 1, Math.floor(point.x * cols));
  const row = Math.min(rows - 1, Math.floor(point.y * rows));
  return row * cols + col;
}

/** Normalized rectangle of a grid cell. */
export function cellBox(index: number, cols = GRID_COLS, rows = GRID_ROWS): Box {
  const row = Math.floor(index / cols);
  const col = index % cols;
  return { x: col / cols, y: row / rows, w: 1 / cols, h: 1 / rows };
}

/** Cells crossed by a straight drag from a to b, so a fast brush stroke leaves no gaps. */
export function cellsAlong(a: Point, b: Point, cols = GRID_COLS, rows = GRID_ROWS): number[] {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b.x - a.x) * cols, Math.abs(b.y - a.y) * rows) * 2));
  const cells = new Set<number>();
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const cell = cellAt({ x: clamp(a.x + (b.x - a.x) * t), y: clamp(a.y + (b.y - a.y) * t) }, cols, rows);
    if (cell !== null) cells.add(cell);
  }
  return [...cells];
}
