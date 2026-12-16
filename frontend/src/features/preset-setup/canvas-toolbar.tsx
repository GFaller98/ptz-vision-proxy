import {
  Brush,
  Clock,
  Crosshair,
  Grid3x3,
  MousePointer2,
  Radio,
  SquareDashed,
  Video,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { LIGHTING_STATES } from '@/lib/lighting';
import { cn } from '@/lib/utils';

import { useStudio, type Layer, type Tool, type View } from './studio-context';

const TOOLS: { id: Tool; label: string; short: string; key: string; icon: LucideIcon; help: string }[] = [
  {
    id: 'select',
    label: 'Select and move',
    short: 'Select',
    key: 'V',
    icon: MousePointer2,
    help: 'Drag boxes to move them, corners to resize',
  },
  {
    id: 'landmark',
    label: 'Add landmark',
    short: 'Landmark',
    key: 'L',
    icon: Crosshair,
    help: 'Click a fixed detail on the picture',
  },
  {
    id: 'deadzone',
    label: 'Dead-zone brush',
    short: 'Dead zones',
    key: 'D',
    icon: Brush,
    help: 'Paint areas that move on their own',
  },
];

const LAYERS: { id: Layer; label: string; icon: LucideIcon }[] = [
  { id: 'landmarks', label: 'Landmarks', icon: SquareDashed },
  { id: 'deadzones', label: 'Dead zones', icon: Grid3x3 },
  { id: 'clock', label: 'Clock', icon: Clock },
  { id: 'match', label: 'Live match', icon: Radio },
];

function Hint({ label, shortcut, children }: { label: string; shortcut?: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        {label}
        {shortcut ? <Kbd>{shortcut}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  );
}

/** Segmented control on the dark canvas chrome. */
function Segment({
  pressed,
  disabled,
  onClick,
  label,
  children,
  className,
}: {
  pressed: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap text-zinc-300 transition-colors outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35',
        pressed && 'bg-white/15 text-white shadow-[inset_0_0_0_1px_rgb(255_255_255/0.08)]',
        className,
      )}
    >
      {children}
    </button>
  );
}

/**
 * The strip above the canvas: tools on the left, what the canvas shows in the middle, layers on the right.
 * Dark in both themes, like the picture under it. Wraps to two rows on phones so no control is cut off.
 */
export function CanvasToolbar() {
  const { tool, setTool, view, showView, preset, layers, toggleLayer, nowState, lastCheck } = useStudio();
  const slots = new Map(preset.lighting_slots.map((slot) => [slot.state, slot]));

  return (
    <div
      role="toolbar"
      aria-label="Studio tools"
      className="flex min-h-11 shrink-0 [scrollbar-width:none] flex-wrap items-center gap-x-2 gap-y-1 border-b border-white/10 bg-zinc-950 px-2 py-1 text-zinc-100 md:flex-nowrap md:overflow-x-auto"
    >
      <div role="group" aria-label="Tool" className="flex items-center gap-0.5 rounded-lg bg-white/5 p-0.5">
        {TOOLS.map((item) => {
          const Icon = item.icon;
          return (
            <Hint key={item.id} label={`${item.label}. ${item.help}`} shortcut={item.key}>
              <Segment pressed={tool === item.id} onClick={() => setTool(item.id)} label={item.label}>
                <Icon className="size-4" />
                <span className="hidden min-[1700px]:inline">{item.short}</span>
              </Segment>
            </Hint>
          );
        })}
      </div>

      <div
        className="mx-auto flex items-center gap-0.5 rounded-lg bg-white/5 p-0.5"
        role="group"
        aria-label="Picture"
      >
        <Hint label="The live picture, refreshed every few seconds">
          <Segment pressed={view === 'live'} onClick={() => showView('live')} label="Live picture">
            <Video className="size-4" />
            Live
          </Segment>
        </Hint>
        {LIGHTING_STATES.map((state) => {
          const Icon = state.icon;
          const count = slots.get(state.id)?.active_ids.length ?? 0;
          const v = state.id as View;
          return (
            <Hint
              key={state.id}
              label={count ? `Saved ${state.label} sample` : `No ${state.label} sample yet`}
            >
              {/* A span keeps the tooltip working on a disabled button. */}
              <span>
                <Segment
                  pressed={view === v}
                  disabled={count === 0}
                  onClick={() => showView(v)}
                  label={`Saved ${state.label} sample`}
                >
                  <Icon className="size-4" />
                  <span className="hidden lg:inline">{state.short}</span>
                  {nowState === state.id ? (
                    <span className="size-1.5 rounded-full bg-success" aria-label="(camera sees this now)" />
                  ) : null}
                </Segment>
              </span>
            </Hint>
          );
        })}
      </div>

      <div role="group" aria-label="Layers" className="flex items-center gap-0.5">
        {LAYERS.map((layer) => {
          const Icon = layer.icon;
          const unavailable =
            (layer.id === 'clock' && preset.overlay_cells.length === 0) ||
            (layer.id === 'match' && !lastCheck);
          const why =
            layer.id === 'clock' && unavailable
              ? 'No on-screen clock found (calibrate the camera to find it)'
              : layer.id === 'match' && unavailable
                ? 'Run “Check without moving” to see where landmarks are found'
                : `Show or hide ${layer.label.toLowerCase()}`;
          return (
            <Hint key={layer.id} label={why}>
              <span>
                <Segment
                  pressed={layers[layer.id] && !unavailable}
                  disabled={unavailable}
                  onClick={() => toggleLayer(layer.id)}
                  label={layer.label}
                  className="px-1.5"
                >
                  <Icon className="size-3.5" />
                  <span className="sr-only">{layer.label}</span>
                </Segment>
              </span>
            </Hint>
          );
        })}
      </div>
    </div>
  );
}
