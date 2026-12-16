import type { Landmark, MeasuredLandmark } from '@/api/types';
import { FrameRect, type Size } from '@/components/frame-viewer';

export interface CompareMarksProps {
  /** Source size of the picture (px), to draw the arrow head with the right proportions. */
  frame: Size;
  /** Saved landmarks (positions in the saved view). */
  saved: readonly Landmark[];
  /** Where the last check looked for each landmark in the live picture; null when nothing was measured. */
  measured: readonly MeasuredLandmark[] | null;
  /** Measured offset in source px (live minus saved); null when nothing was measured. */
  offset: { dx: number; dy: number } | null;
}

/**
 * SVG marks for FrameViewer (normalized coordinates): found landmarks as solid green boxes where they are now,
 * missing ones as dashed red boxes where they should be, the saved position of found ones as faint dashed
 * boxes, and an arrow for the correction the camera needs.
 */
export function CompareMarks({ frame, saved, measured, offset }: CompareMarksProps) {
  const savedById = new Map(saved.map((landmark) => [landmark.id, landmark]));

  if (!measured) {
    return (
      <g>
        {saved
          .filter((landmark) => landmark.enabled)
          .map((landmark) => (
            <FrameRect
              key={landmark.id}
              box={landmark}
              data-landmark="saved"
              className="stroke-white/80"
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
          ))}
      </g>
    );
  }

  return (
    <g>
      {measured.map((landmark) => {
        const home = savedById.get(landmark.id);
        if (!landmark.found) {
          return (
            <FrameRect
              key={landmark.id}
              box={home ?? landmark}
              data-landmark="missing"
              className="stroke-danger"
              strokeWidth={2}
              strokeDasharray="5 4"
            />
          );
        }
        return (
          <g key={landmark.id}>
            {home ? (
              <FrameRect
                box={home}
                data-landmark="saved"
                className="stroke-white/60"
                strokeWidth={1}
                strokeDasharray="3 3"
              />
            ) : null}
            <FrameRect box={landmark} data-landmark="found" className="stroke-success" strokeWidth={2} />
          </g>
        );
      })}
      {offset ? <CorrectionArrow frame={frame} dx={offset.dx} dy={offset.dy} /> : null}
    </g>
  );
}

/** Arrows shorter than this (px) are noise; none is drawn. */
const MIN_ARROW_PX = 2;
/** Shortest arrow drawn, as a fraction of the picture width. */
const MIN_ARROW_FRACTION = 0.08;

/**
 * From the centre towards where the saved view's centre is: the way the picture has to move. Built in source
 * px and converted to normalized coordinates, so the head keeps its shape on the stretched SVG.
 */
export function CorrectionArrow({ frame, dx, dy }: { frame: Size; dx: number; dy: number }) {
  const length = Math.hypot(dx, dy);
  if (length < MIN_ARROW_PX || frame.width <= 0 || frame.height <= 0) return null;
  // A few pixels would be a dot: small corrections are drawn at a readable length, in the true direction.
  const drawn = Math.max(length, frame.width * MIN_ARROW_FRACTION);
  const ux = -dx / length;
  const uy = -dy / length;
  const start = { x: frame.width / 2, y: frame.height / 2 };
  const end = { x: start.x + ux * drawn, y: start.y + uy * drawn };
  const head = Math.min(drawn * 0.5, Math.max(10, frame.width * 0.02));
  const base = { x: end.x - ux * head, y: end.y - uy * head };
  const half = head * 0.5;
  const left = { x: base.x - uy * half, y: base.y + ux * half };
  const right = { x: base.x + uy * half, y: base.y - ux * half };
  const n = (p: { x: number; y: number }) => `${p.x / frame.width},${p.y / frame.height}`;
  return (
    <g data-testid="correction-arrow" className="text-warning">
      <line
        x1={start.x / frame.width}
        y1={start.y / frame.height}
        x2={base.x / frame.width}
        y2={base.y / frame.height}
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <polygon points={`${n(end)} ${n(left)} ${n(right)}`} fill="currentColor" />
    </g>
  );
}
