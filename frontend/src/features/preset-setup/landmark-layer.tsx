import { X } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import type { Landmark } from '@/api/types';
import {
  FrameBox,
  moveBox,
  resizeBox,
  useFrameViewer,
  type Box,
  type Handle,
} from '@/components/frame-viewer';
import { cn } from '@/lib/utils';

import { GRADE } from './grade';
import { useStudio } from './studio-context';
import { boxOf, MAX_BOX, MIN_BOX, sameBox, toDisplay, toMaster } from './studio-geometry';

/** A pointer that moves less than this (CSS px) is a click, not a drag. */
const DRAG_SLOP = 3;
const KEYBOARD_COMMIT_MS = 400;
const CORNERS: { handle: Handle; className: string; cursor: string }[] = [
  { handle: 'nw', className: '-top-1.5 -left-1.5', cursor: 'nwse-resize' },
  { handle: 'ne', className: '-top-1.5 -right-1.5', cursor: 'nesw-resize' },
  { handle: 'sw', className: '-bottom-1.5 -left-1.5', cursor: 'nesw-resize' },
  { handle: 'se', className: '-right-1.5 -bottom-1.5', cursor: 'nwse-resize' },
];

export interface LandmarkLayerProps {
  /** Boxes take pointer input (select and landmark tools); false lets the dead-zone brush through. */
  interactive: boolean;
  /** Save a moved or resized box, in main-sample space. Resolves when the server answered. */
  onCommit: (id: string, box: Box) => Promise<unknown>;
  onDelete: (id: string) => void;
}

/**
 * Landmark boxes on the studio canvas. Drag a box to move it, drag a corner to resize it, the x removes it.
 * A focused box also moves with the arrow keys (1 px, Shift 10 px). While a change is on its way the box stays
 * where the user put it (a draft), then follows the server's answer.
 */
export function LandmarkLayer({ interactive, onCommit, onDelete }: LandmarkLayerProps) {
  const { preset, frame, shift } = useStudio();
  const [drafts, setDrafts] = useState<Record<string, Box>>({});

  const setDraft = (id: string, box: Box | null) =>
    setDrafts((current) => {
      const next = { ...current };
      if (box) next[id] = box;
      else delete next[id];
      return next;
    });

  const commit = (id: string, display: Box) => {
    setDraft(id, display);
    void onCommit(id, toMaster(display, frame, shift))
      .catch(() => undefined)
      .finally(() => setDraft(id, null));
  };

  return (
    <>
      {preset.landmark_list.map((landmark, index) => {
        const saved = toDisplay(boxOf(landmark), frame, shift);
        return (
          <LandmarkBox
            key={landmark.id}
            landmark={landmark}
            number={index + 1}
            box={drafts[landmark.id] ?? saved}
            interactive={interactive}
            onDraft={(box) => setDraft(landmark.id, box)}
            onCommit={(box) => (sameBox(box, saved) ? setDraft(landmark.id, null) : commit(landmark.id, box))}
            onDelete={() => onDelete(landmark.id)}
          />
        );
      })}
    </>
  );
}

interface LandmarkBoxProps {
  landmark: Landmark;
  number: number;
  box: Box;
  interactive: boolean;
  onDraft: (box: Box | null) => void;
  onCommit: (box: Box) => void;
  onDelete: () => void;
}

function LandmarkBox({ landmark, number, box, interactive, onDraft, onCommit, onDelete }: LandmarkBoxProps) {
  const { selectedId, setSelectedId, hoveredId, setHoveredId } = useStudio();
  const { stageRef, frame } = useFrameViewer();
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    pointerId: number;
    x: number;
    y: number;
    start: Box;
    handle: Handle | null;
    moved: boolean;
    last: Box;
  } | null>(null);
  const keyTimer = useRef<number | undefined>(undefined);
  const keyBox = useRef<Box | null>(null);
  useEffect(() => () => window.clearTimeout(keyTimer.current), []);

  const selected = selectedId === landmark.id;
  const hovered = hoveredId === landmark.id;
  const grade = GRADE[landmark.badge];
  const active = interactive && (selected || hovered);

  const begin = (event: ReactPointerEvent<HTMLElement>, handle: Handle | null) => {
    if (!interactive || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    try {
      ref.current?.setPointerCapture?.(event.pointerId);
    } catch {
      // The pointer is already gone (or synthetic); the drag still works while it stays over the box.
    }
    ref.current?.focus({ preventScroll: true });
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      start: box,
      handle,
      moved: false,
      last: box,
    };
    setSelectedId(landmark.id);
  };

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const pxX = event.clientX - current.x;
    const pxY = event.clientY - current.y;
    if (!current.moved && Math.hypot(pxX, pxY) < DRAG_SLOP) return;
    current.moved = true;
    const dx = pxX / rect.width;
    const dy = pxY / rect.height;
    const next = current.handle
      ? resizeBox(current.start, current.handle, dx, dy, { width: MIN_BOX, height: MIN_BOX })
      : moveBox(current.start, dx, dy);
    if (next.w > MAX_BOX || next.h > MAX_BOX) return;
    current.last = next;
    onDraft(next);
  };

  const end = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (ref.current?.hasPointerCapture?.(event.pointerId)) ref.current.releasePointerCapture(event.pointerId);
    if (current.moved) onCommit(current.last);
  };

  const cancel = () => {
    if (!drag.current) return;
    drag.current = null;
    onDraft(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!interactive) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      onDelete();
      return;
    }
    if (event.key === 'Escape') {
      setSelectedId(null);
      ref.current?.blur();
      return;
    }
    const step = event.shiftKey ? 10 : 1;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = moves[event.key];
    if (!delta) return;
    // Arrows move the box here; on the bare canvas they move the camera.
    event.preventDefault();
    event.stopPropagation();
    const from = keyBox.current ?? box;
    const next = moveBox(from, delta[0] / frame.width, delta[1] / frame.height);
    keyBox.current = next;
    onDraft(next);
    window.clearTimeout(keyTimer.current);
    keyTimer.current = window.setTimeout(() => {
      keyBox.current = null;
      onCommit(next);
    }, KEYBOARD_COMMIT_MS);
  };

  const description = `Landmark ${number}: ${grade.label}. ${landmark.reason}`;

  return (
    <FrameBox
      box={box}
      ref={ref}
      role="button"
      tabIndex={interactive ? 0 : -1}
      aria-label={description}
      aria-pressed={selected}
      data-landmark={landmark.id}
      data-badge={landmark.badge}
      onPointerDown={(event) => begin(event, null)}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={cancel}
      onLostPointerCapture={() => {
        if (drag.current?.moved) {
          const last = drag.current.last;
          drag.current = null;
          onCommit(last);
        }
      }}
      onPointerEnter={() => setHoveredId(landmark.id)}
      onPointerLeave={() => setHoveredId(null)}
      onFocus={() => setSelectedId(landmark.id)}
      onKeyDown={onKeyDown}
      className={cn(
        'group/box rounded-[3px] border-2 outline-none',
        grade.box,
        interactive ? 'pointer-events-auto cursor-move' : 'pointer-events-none',
        !landmark.enabled && 'border-dashed opacity-60',
        active && 'z-10 ring-2 ring-white/80',
        selected && 'bg-white/10',
      )}
    >
      <span
        className={cn(
          'tabular absolute -top-[1.35rem] left-[-2px] flex h-5 min-w-5 items-center justify-center rounded-[4px] px-1 text-[11px] leading-none font-semibold shadow-sm',
          grade.chip,
        )}
        aria-hidden
      >
        {number}
      </span>
      {active ? (
        <span
          className="pointer-events-none absolute top-full left-[-2px] z-20 mt-1.5 w-max max-w-56 rounded-md bg-black/80 px-2 py-1 text-[11px] leading-snug text-white shadow-lg backdrop-blur-sm"
          aria-hidden
        >
          <span className="font-medium">
            {landmark.label} · {grade.label}
          </span>
          <span className="block text-white/75">{landmark.reason}</span>
        </span>
      ) : null}
      {interactive && active ? (
        <>
          {CORNERS.map((corner) => (
            <span
              key={corner.handle}
              data-handle={corner.handle}
              onPointerDown={(event) => begin(event, corner.handle)}
              style={{ cursor: corner.cursor }}
              className={cn(
                'absolute size-3 rounded-[2px] border border-black/50 bg-white shadow',
                corner.className,
              )}
              aria-hidden
            />
          ))}
          <button
            type="button"
            aria-label={`Remove landmark ${number}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onDelete();
            }}
            className="absolute -top-[1.35rem] -right-[2px] flex size-5 items-center justify-center rounded-[4px] bg-black/75 text-white shadow-sm hover:bg-danger focus-visible:ring-2 focus-visible:ring-white"
          >
            <X className="size-3.5" />
          </button>
        </>
      ) : null}
    </FrameBox>
  );
}
