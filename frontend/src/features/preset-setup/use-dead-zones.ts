import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { errorMessage } from '@/api/client';
import type { PresetDetail } from '@/api/types';
import { cellAt, cellsAlong, type FramePointerEvent, type Point } from '@/components/frame-viewer';

import { applyCells, sameCells } from './studio-geometry';
import { usePatchIgnoreCells } from './use-preset-mutations';

/** Wait this long after the brush stops before saving, so one stroke is one request. */
export const DEAD_ZONE_DEBOUNCE_MS = 300;

/**
 * Dead zones painted on the 16 x 9 grid. The brush edits a local copy at once; the full cell list goes to the
 * server once the brush rests. A failed save rolls back to the server's cells.
 *
 * The first cell of a stroke decides: painting over an empty cell paints, over a dead cell erases. Alt or the
 * right mouse button always erases.
 */
export function useDeadZones(preset: PresetDetail) {
  const patch = usePatchIgnoreCells(preset.id);
  const [local, setLocal] = useState<number[] | null>(null);
  const cells = local ?? preset.ignore_cells;
  const cellsRef = useRef(cells);
  const stroke = useRef<{ paint: boolean; last: Point } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [hoverCell, setHoverCell] = useState<number | null>(null);
  const { mutateAsync } = patch;
  /** One save at a time, so answers arrive in order. `dirty`: cells changed while a save was out. */
  const inFlight = useRef(false);
  const dirty = useRef(false);

  useEffect(() => {
    cellsRef.current = cells;
  }, [cells]);

  const update = useCallback((next: number[]) => {
    cellsRef.current = next;
    setLocal(next);
  }, []);

  const send = useCallback(() => {
    if (inFlight.current) {
      dirty.current = true;
      return;
    }
    inFlight.current = true;
    void (async () => {
      do {
        dirty.current = false;
        try {
          const saved = await mutateAsync(cellsRef.current);
          // Keep the local copy if the brush moved on while this request was out.
          if (!dirty.current && sameCells(cellsRef.current, saved.ignore_cells)) setLocal(null);
        } catch (error) {
          // Newer strokes are still to be sent: keep them, the next round carries them.
          if (!dirty.current) setLocal(null);
          toast.error(`Could not save the dead zones: ${errorMessage(error)}`);
        }
      } while (dirty.current);
      inFlight.current = false;
    })();
  }, [mutateAsync]);

  // Leaving the page within the debounce window still saves the last stroke.
  useEffect(
    () => () => {
      if (timer.current === undefined) return;
      window.clearTimeout(timer.current);
      timer.current = undefined;
      send();
    },
    [send],
  );

  const commit = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      send();
    }, DEAD_ZONE_DEBOUNCE_MS);
  }, [send]);

  const onPointerEvent = useCallback(
    (event: FramePointerEvent) => {
      const point = { x: event.x, y: event.y };
      switch (event.phase) {
        case 'down': {
          const cell = cellAt(point);
          if (cell === null) return;
          const erase = event.event.button === 2 || event.event.altKey;
          const paint = !erase && !cellsRef.current.includes(cell);
          stroke.current = { paint, last: point };
          update(applyCells(cellsRef.current, [cell], paint));
          return;
        }
        case 'move': {
          setHoverCell(cellAt(point));
          const current = stroke.current;
          if (!current) return;
          update(applyCells(cellsRef.current, cellsAlong(current.last, point), current.paint));
          current.last = point;
          return;
        }
        case 'hover':
          setHoverCell(cellAt(point));
          return;
        case 'leave':
          setHoverCell(null);
          return;
        case 'up':
        case 'cancel':
          if (!stroke.current) return;
          stroke.current = null;
          commit();
          return;
      }
    },
    [commit, update],
  );

  const set = useCallback(
    (next: number[]) => {
      update(next);
      commit();
    },
    [commit, update],
  );

  const clockMarked = preset.overlay_cells.length > 0 && preset.overlay_cells.every((c) => cells.includes(c));

  return {
    cells,
    hoverCell,
    onPointerEvent,
    saving: patch.isPending || local !== null,
    clockMarked,
    ignoreClock: () => set(applyCells(cellsRef.current, preset.overlay_cells, true)),
    clear: () => set([]),
  };
}
