import { useCallback, type RefObject } from 'react';

import { clientDeltaToSource, clientToNormalized, type Point, type Size } from './geometry';

/**
 * Converts pointer positions over an element (the FrameViewer stage) into normalized picture coordinates.
 * Reads the element's rect at call time, so it stays right after resizes and scrolls.
 */
export function useNormalizedPointer(stageRef: RefObject<HTMLElement | null>) {
  const toNormalized = useCallback(
    (event: { clientX: number; clientY: number }, clampToFrame = true): Point => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return clientToNormalized(rect, event.clientX, event.clientY, clampToFrame);
    },
    [stageRef],
  );
  const deltaToSource = useCallback(
    (frame: Size, dx: number, dy: number): Point => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return clientDeltaToSource(rect, frame, dx, dy);
    },
    [stageRef],
  );
  return { toNormalized, deltaToSource };
}
