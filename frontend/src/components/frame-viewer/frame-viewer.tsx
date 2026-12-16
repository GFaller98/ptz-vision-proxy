import {
  type ComponentProps,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type SVGProps,
} from 'react';

import { cn } from '@/lib/utils';

import { FrameViewerContext, type FrameViewerContextValue } from './frame-viewer-context';

import {
  clientDeltaToSource,
  clientToNormalized,
  containSize,
  type Box,
  type Point,
  type Size,
} from './geometry';

export interface FrameOverlay {
  /** Picture drawn over the base (a saved sample, the master view). Same size as the frame. */
  src: string;
  /** 0..1, default 0.5. */
  opacity?: number;
  /** 'difference' shows misalignment as bright edges. */
  blend?: 'normal' | 'difference';
  /** Shift in source px, [dx, dy]. */
  offset?: [number, number];
}

export interface FramePointerEvent {
  phase: 'down' | 'move' | 'up' | 'cancel' | 'hover' | 'leave';
  /** Normalized position, clamped to the picture. */
  x: number;
  y: number;
  /** Normalized position, unclamped (can be < 0 or > 1 while dragging past the edge). */
  raw: Point;
  /** Movement since the pointer went down, in source px (0 for hover). */
  dragSource: Point;
  /** True while a pointer is down on the stage. */
  dragging: boolean;
  event: PointerEvent<HTMLDivElement>;
}

export interface FrameViewerProps {
  /** The picture: an image URL, or an element that fills the stage (e.g. <SnapshotImage fit="fill" />). */
  base: string | ReactNode;
  /** Source size of the picture. Defaults to the base image's natural size, or 16:9 until it is known. */
  frame?: Size | null;
  overlay?: FrameOverlay | null;
  /** Drag (and arrow keys: 1 px, Shift 10 px) move the overlay; reported through onOverlayOffsetChange. */
  draggableOverlay?: boolean;
  onOverlayOffsetChange?: (offset: [number, number]) => void;
  /** SVG drawn in normalized coordinates (viewBox 0 0 1 1). Use vectorEffect="non-scaling-stroke" on strokes. */
  children?: ReactNode;
  /** HTML drawn over the picture in normalized coordinates (see FrameBox). Above the SVG layer. */
  layers?: ReactNode;
  /** A primary click or tap on the picture, in normalized coordinates. Not called after a drag. */
  onPointer?: (x: number, y: number, event: PointerEvent<HTMLDivElement>) => void;
  /** Every pointer phase over the stage, for tools (brush, box drawing). The stage captures the pointer while down. */
  onPointerEvent?: (event: FramePointerEvent) => void;
  /**
   * true: fill the parent (which needs a height) and letterbox the picture inside it, as the studio canvas does.
   * false (default): full width, height from the aspect ratio.
   */
  fill?: boolean;
  /** CSS cursor over the stage, e.g. 'crosshair' for the landmark tool. */
  cursor?: CSSProperties['cursor'];
  /** Makes the stage focusable (tabIndex 0) so it can take keyboard input. Implied by draggableOverlay. */
  focusable?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onFrameSize?: (frame: Size) => void;
  className?: string;
  stageClassName?: string;
  'aria-label'?: string;
}

const DEFAULT_FRAME: Size = { width: 16, height: 9 };
/** A pointer that moves less than this (CSS px) between down and up counts as a click. */
const CLICK_SLOP = 4;

/**
 * The canvas every picture screen builds on (compare, camera stage, preset studio).
 *
 * Layers, bottom to top: base picture, optional overlay picture (opacity, blend, offset), an SVG layer in
 * normalized coordinates (children), an HTML layer in normalized coordinates (layers). The stage keeps the
 * picture's aspect ratio, so normalized coordinates map straight onto it, and a ResizeObserver keeps
 * stageSize current for anything that needs screen sizes.
 */
export function FrameViewer({
  base,
  frame: frameProp,
  overlay,
  draggableOverlay = false,
  onOverlayOffsetChange,
  children,
  layers,
  onPointer,
  onPointerEvent,
  fill = false,
  cursor,
  focusable,
  onKeyDown,
  onFrameSize,
  className,
  stageClassName,
  'aria-label': ariaLabel,
}: FrameViewerProps) {
  const outerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [outerSize, setOuterSize] = useState<Size>({ width: 0, height: 0 });
  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 });
  const frame = frameProp ?? natural ?? DEFAULT_FRAME;

  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const size = { width: entry.contentRect.width, height: entry.contentRect.height };
        if (entry.target === outerRef.current) setOuterSize(size);
        else setStageSize(size);
      }
    });
    if (outerRef.current) observer.observe(outerRef.current);
    if (stageRef.current) observer.observe(stageRef.current);
    return () => observer.disconnect();
  }, []);

  const toNormalized = useCallback((event: { clientX: number; clientY: number }, clampToFrame = true) => {
    const rect = stageRef.current?.getBoundingClientRect();
    return rect ? clientToNormalized(rect, event.clientX, event.clientY, clampToFrame) : { x: 0, y: 0 };
  }, []);
  const deltaToSource = useCallback(
    (dx: number, dy: number) => {
      const rect = stageRef.current?.getBoundingClientRect();
      return rect ? clientDeltaToSource(rect, frame, dx, dy) : { x: 0, y: 0 };
    },
    [frame],
  );

  // Pointer tracking: start position, overlay offset at the start, whether it moved past the click slop.
  const drag = useRef<{
    id: number;
    startX: number;
    startY: number;
    moved: boolean;
    offset: [number, number];
  } | null>(null);
  const overlayOffset: [number, number] = overlay?.offset ?? [0, 0];

  const report = (phase: FramePointerEvent['phase'], event: PointerEvent<HTMLDivElement>) => {
    if (!onPointerEvent) return;
    const raw = toNormalized(event, false);
    const current = drag.current;
    const dragSource = current
      ? deltaToSource(event.clientX - current.startX, event.clientY - current.startY)
      : { x: 0, y: 0 };
    onPointerEvent({
      phase,
      x: Math.min(1, Math.max(0, raw.x)),
      y: Math.min(1, Math.max(0, raw.y)),
      raw,
      dragSource,
      dragging: current !== null,
      event,
    });
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse' && !onPointerEvent) return;
    drag.current = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      offset: overlayOffset,
    };
    // Capture fails for stale or synthetic pointers (NotFoundError); dragging still works without it.
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* ignore */
    }
    report('down', event);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) {
      report('hover', event);
      return;
    }
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (!current.moved && Math.hypot(dx, dy) > CLICK_SLOP) current.moved = true;
    if (draggableOverlay && onOverlayOffsetChange && current.moved) {
      const shift = deltaToSource(dx, dy);
      onOverlayOffsetChange([
        Math.round(current.offset[0] + shift.x),
        Math.round(current.offset[1] + shift.y),
      ]);
    }
    report('move', event);
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    report('up', event);
    drag.current = null;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      /* ignore */
    }
    if (!current.moved && event.button === 0 && onPointer) {
      const point = toNormalized(event);
      onPointer(point.x, point.y, event);
    }
  };

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    report('cancel', event);
    drag.current = null;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || !draggableOverlay || !onOverlayOffsetChange) return;
    const step = event.shiftKey ? 10 : 1;
    const move: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = move[event.key];
    if (!delta) return;
    event.preventDefault();
    onOverlayOffsetChange([overlayOffset[0] + delta[0], overlayOffset[1] + delta[1]]);
  };

  const fitted = fill ? containSize(outerSize, frame) : null;
  const stageStyle: CSSProperties = fill
    ? { width: fitted?.width || '100%', height: fitted?.height || '100%', cursor }
    : { aspectRatio: `${frame.width} / ${frame.height}`, cursor };

  const context = useMemo<FrameViewerContextValue>(
    () => ({ frame, stageSize, stageRef, toNormalized, deltaToSource }),
    [frame, stageSize, toNormalized, deltaToSource],
  );

  const baseNode =
    typeof base === 'string' ? (
      <img
        src={base}
        alt=""
        draggable={false}
        onLoad={(event) => {
          const size = { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight };
          setNatural(size);
          onFrameSize?.(size);
        }}
        className="absolute inset-0 size-full object-fill select-none"
      />
    ) : (
      <div className="absolute inset-0">{base}</div>
    );

  const interactive = Boolean(onPointer || onPointerEvent || draggableOverlay);

  return (
    <FrameViewerContext.Provider value={context}>
      <div
        ref={outerRef}
        className={cn(
          fill ? 'relative flex size-full min-h-0 items-center justify-center' : 'relative w-full',
          className,
        )}
      >
        <div
          ref={stageRef}
          // Focusable means it takes keys (arrows move the camera), so it is an application, not an image.
          role={interactive || focusable ? 'application' : 'img'}
          aria-label={ariaLabel ?? 'Camera picture'}
          aria-roledescription={interactive || focusable ? 'picture editor' : undefined}
          tabIndex={focusable || draggableOverlay ? 0 : undefined}
          onPointerDown={interactive ? handlePointerDown : undefined}
          onPointerMove={interactive ? handlePointerMove : undefined}
          onPointerUp={interactive ? handlePointerUp : undefined}
          onPointerCancel={interactive ? handlePointerCancel : undefined}
          onPointerLeave={onPointerEvent ? (event) => !drag.current && report('leave', event) : undefined}
          onKeyDown={handleKeyDown}
          onContextMenu={onPointerEvent ? (event) => event.preventDefault() : undefined}
          style={stageStyle}
          className={cn(
            'relative overflow-hidden bg-stage outline-none select-none focus-visible:ring-2 focus-visible:ring-ring',
            interactive && 'touch-none',
            !fill && 'w-full',
            stageClassName,
          )}
        >
          {baseNode}
          {overlay ? (
            <img
              src={overlay.src}
              alt=""
              draggable={false}
              className="pointer-events-none absolute inset-0 size-full object-fill select-none"
              style={{
                opacity: overlay.opacity ?? 0.5,
                mixBlendMode: overlay.blend === 'difference' ? 'difference' : 'normal',
                transform: `translate(${(overlayOffset[0] / frame.width) * 100}%, ${(overlayOffset[1] / frame.height) * 100}%)`,
              }}
            />
          ) : null}
          {children ? (
            <svg
              viewBox="0 0 1 1"
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
              aria-hidden
            >
              {children}
            </svg>
          ) : null}
          {layers ? <div className="pointer-events-none absolute inset-0">{layers}</div> : null}
        </div>
      </div>
    </FrameViewerContext.Provider>
  );
}

export interface FrameBoxProps extends Omit<ComponentProps<'div'>, 'style'> {
  box: Box;
  style?: CSSProperties;
}

/**
 * An HTML box placed in normalized picture coordinates, for FrameViewer `layers`. Not interactive unless
 * it sets pointer-events-auto (the layer itself lets pointer events through to the stage).
 */
export function FrameBox({ box, style, className, ...props }: FrameBoxProps) {
  return (
    <div
      className={cn('absolute', className)}
      style={{
        left: `${box.x * 100}%`,
        top: `${box.y * 100}%`,
        width: `${box.w * 100}%`,
        height: `${box.h * 100}%`,
        ...style,
      }}
      {...props}
    />
  );
}

export interface FrameRectProps extends Omit<SVGProps<SVGRectElement>, 'x' | 'y' | 'width' | 'height'> {
  box: Box;
}

/** An SVG rectangle in normalized coordinates whose stroke keeps its width at any size. */
export function FrameRect({ box, ...props }: FrameRectProps) {
  return (
    <rect
      x={box.x}
      y={box.y}
      width={box.w}
      height={box.h}
      vectorEffect="non-scaling-stroke"
      fill="none"
      {...props}
    />
  );
}
