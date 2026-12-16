import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Loader2,
  Move,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useIsMobile } from '@/hooks/use-mobile';
import { useLocalStorage } from '@/lib/use-local-storage';
import { cn } from '@/lib/utils';

import { STEPS, useNudgeStep } from './nudge-step';
import type { NudgeDirection } from './use-camera-actions';

// The preset studio (WP4) imports the pad and its step size from here.
// eslint-disable-next-line react-refresh/only-export-components
export { useNudgeStep } from './nudge-step';

const ARROWS: Record<NudgeDirection, { icon: LucideIcon; label: string; area: string }> = {
  up: { icon: ChevronUp, label: 'Move up', area: 'col-start-2 row-start-1' },
  left: { icon: ChevronLeft, label: 'Move left', area: 'col-start-1 row-start-2' },
  right: { icon: ChevronRight, label: 'Move right', area: 'col-start-3 row-start-2' },
  down: { icon: ChevronDown, label: 'Move down', area: 'col-start-2 row-start-3' },
};

function PadButton({
  label,
  disabled,
  onClick,
  className,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            'flex size-8 items-center justify-center rounded-md text-white/90 transition-colors outline-none hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/70 active:bg-white/25 disabled:pointer-events-none disabled:opacity-40',
            className,
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  );
}

export interface PtzPadProps {
  onNudge: (direction: NudgeDirection, px: number) => void;
  /** A move is on its way. */
  pending?: boolean;
  disabled?: boolean;
  /** Why the pad is disabled (shown under it). */
  disabledReason?: string;
  className?: string;
}

/**
 * Floating pan and tilt pad over the camera picture: four arrows and the step size. Collapses to one button
 * so it never hides the picture for long.
 */
export function PtzPad({ onNudge, pending, disabled, disabledReason, className }: PtzPadProps) {
  const [step, setStep, px] = useNudgeStep();
  // On phones the pad starts folded so it does not cover a third of the picture.
  const narrow = useIsMobile();
  const [open, setOpen] = useLocalStorage<boolean>(
    narrow ? 'ptz.padOpen.narrow' : 'ptz.padOpen',
    !narrow,
    (v) => (typeof v === 'boolean' ? v : undefined),
  );

  if (!open) {
    return (
      <div className={cn('rounded-lg bg-black/55 p-1 shadow-lg backdrop-blur-md', className)}>
        <PadButton label="Show pan and tilt controls" onClick={() => setOpen(true)}>
          <Move className="size-4" />
        </PadButton>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label="Pan and tilt"
      className={cn(
        'flex flex-col items-center gap-1.5 rounded-xl bg-black/55 p-1.5 text-white shadow-lg ring-1 ring-white/10 backdrop-blur-md',
        className,
      )}
    >
      <div className="grid grid-cols-3 grid-rows-3 gap-0.5">
        {(Object.keys(ARROWS) as NudgeDirection[]).map((direction) => {
          const arrow = ARROWS[direction];
          const Icon = arrow.icon;
          return (
            <PadButton
              key={direction}
              label={`${arrow.label} (${px} px)`}
              disabled={disabled || pending}
              onClick={() => onNudge(direction, px)}
              className={arrow.area}
            >
              <Icon className="size-5" />
            </PadButton>
          );
        })}
        <div className="col-start-2 row-start-2 flex items-center justify-center">
          {pending ? (
            <Loader2 className="size-4 animate-spin text-white/80" aria-label="Moving" />
          ) : (
            <PadButton label="Hide pan and tilt controls" onClick={() => setOpen(false)} className="size-6">
              <X className="size-3.5" />
            </PadButton>
          )}
        </div>
      </div>
      <div role="radiogroup" aria-label="Step size" className="flex rounded-md bg-white/10 p-0.5">
        {STEPS.map((option) => (
          <Tooltip key={option.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                role="radio"
                aria-checked={step === option.id}
                aria-label={`${option.label} steps, ${option.px} px`}
                onClick={() => setStep(option.id)}
                className={cn(
                  'h-5 w-7 rounded-[5px] text-[11px] font-semibold text-white/70 transition-colors outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-white/70',
                  step === option.id && 'bg-white text-black hover:text-black',
                )}
              >
                {option.short}
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {option.label}: {option.px} px
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
      {disabled && disabledReason ? (
        <p className="max-w-24 text-center text-[10px] leading-tight text-white/70">{disabledReason}</p>
      ) : null}
    </div>
  );
}
