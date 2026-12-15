import { cellBox, FrameBox, GRID_COLS, GRID_ROWS } from '@/components/frame-viewer';
import type { CheckResult } from '@/api/types';
import { cn } from '@/lib/utils';

/**
 * Dead zones (ignored grid cells) and the camera's on-screen clock (overlay cells found by calibration).
 * Dead cells are hatched red; clock cells that are not dead yet get a violet dashed outline, so the user sees
 * them pre-marked and can add them with "Ignore the clock". Clock cells that are dead are hatched violet.
 */
export function DeadZoneLayer({
  cells,
  overlayCells,
  showCells,
  showClock,
  brushing,
  hoverCell,
}: {
  cells: readonly number[];
  overlayCells: readonly number[];
  showCells: boolean;
  showClock: boolean;
  /** The brush is the active tool: show the grid and the cell under the pointer. */
  brushing: boolean;
  hoverCell: number | null;
}) {
  const dead = new Set(cells);
  const overlay = new Set(overlayCells);
  return (
    <>
      {brushing ? (
        <svg
          viewBox={`0 0 ${GRID_COLS} ${GRID_ROWS}`}
          preserveAspectRatio="none"
          className="absolute inset-0 size-full"
          aria-hidden
        >
          {Array.from({ length: GRID_COLS - 1 }, (_, i) => (
            <line
              key={`c${i}`}
              x1={i + 1}
              x2={i + 1}
              y1={0}
              y2={GRID_ROWS}
              stroke="white"
              strokeOpacity={0.18}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {Array.from({ length: GRID_ROWS - 1 }, (_, i) => (
            <line
              key={`r${i}`}
              y1={i + 1}
              y2={i + 1}
              x1={0}
              x2={GRID_COLS}
              stroke="white"
              strokeOpacity={0.18}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
      ) : null}
      {showCells
        ? cells.map((cell) => (
            <FrameBox
              key={`dead-${cell}`}
              box={cellBox(cell)}
              data-dead-cell={cell}
              data-clock-cell={overlay.has(cell) ? cell : undefined}
              className={cn(
                'bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgb(255_255_255/0.14)_6px_8px)] ring-1 ring-inset',
                // Clock cells keep their violet once ignored, so they stay apart from painted dead zones.
                overlay.has(cell) ? 'bg-violet-500/35 ring-violet-300/60' : 'bg-danger/35 ring-danger/50',
              )}
            />
          ))
        : null}
      {showClock
        ? overlayCells
            .filter((cell) => !(showCells && dead.has(cell)))
            .map((cell) => (
              <FrameBox
                key={`clock-${cell}`}
                box={cellBox(cell)}
                data-clock-cell={cell}
                className="border border-dashed border-violet-300 bg-violet-500/25"
              />
            ))
        : null}
      {brushing && hoverCell !== null ? (
        <FrameBox
          box={cellBox(hoverCell)}
          className={cn(
            'ring-2 ring-white/90 ring-inset',
            dead.has(hoverCell) ? 'bg-white/10' : 'bg-danger/20',
          )}
        />
      ) : null}
    </>
  );
}

/** Where the last "Check without moving" found each landmark: solid when found, dashed red when missing. */
export function LiveMatchLayer({ check }: { check: CheckResult }) {
  return (
    <>
      {check.landmarks.map((landmark) => (
        <FrameBox
          key={`match-${landmark.id}`}
          box={landmark}
          data-match={landmark.found ? 'found' : 'missing'}
          className={cn(
            'rounded-[3px] border-2',
            landmark.found ? 'border-sky-300 bg-sky-300/10' : 'border-dashed border-danger',
          )}
        />
      ))}
    </>
  );
}
