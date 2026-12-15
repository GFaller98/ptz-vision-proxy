import { createContext, useContext, type RefObject } from 'react';

import type { Point, Size } from './geometry';

export interface FrameViewerContextValue {
  /** Source size of the picture (camera frame pixels). */
  frame: Size;
  /** Size of the stage on screen, in CSS px. */
  stageSize: Size;
  stageRef: RefObject<HTMLDivElement | null>;
  /** Pointer position as normalized picture coordinates. */
  toNormalized: (event: { clientX: number; clientY: number }, clampToFrame?: boolean) => Point;
  /** A movement on screen (CSS px) in source px. */
  deltaToSource: (dx: number, dy: number) => Point;
}

export const FrameViewerContext = createContext<FrameViewerContextValue | null>(null);

/**
 * For components drawn inside a FrameViewer (landmark boxes, brushes, handles) that need the frame size or
 * coordinate conversion, e.g. to turn a drag into a box move.
 */
export function useFrameViewer(): FrameViewerContextValue {
  const value = useContext(FrameViewerContext);
  if (!value) throw new Error('useFrameViewer must be used inside a FrameViewer');
  return value;
}
