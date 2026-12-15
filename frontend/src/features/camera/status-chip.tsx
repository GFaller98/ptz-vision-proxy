import type { LucideIcon } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type ChipTone = 'ok' | 'warn' | 'bad' | 'info' | 'muted';

const TONE: Record<ChipTone, string> = {
  ok: 'bg-success-bg text-success-ink',
  warn: 'bg-warning-bg text-warning-ink',
  bad: 'bg-danger-bg text-danger-ink',
  info: 'bg-info-bg text-info-ink',
  muted: 'bg-muted text-muted-foreground',
};

export interface StatusChipProps extends Omit<ComponentProps<'span'>, 'children'> {
  tone: ChipTone;
  icon?: LucideIcon;
  /** Spin the icon (a running job). */
  spin?: boolean;
  children: ReactNode;
  /** Longer explanation shown on hover and focus. */
  tooltip?: ReactNode;
}

/** A small tinted label for one fact about the camera ("Online", "Calibrated"). */
export function StatusChip({
  tone,
  icon: Icon,
  spin,
  children,
  tooltip,
  className,
  ...props
}: StatusChipProps) {
  const chip = (
    <span
      data-tone={tone}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap',
        TONE[tone],
        className,
      )}
      tabIndex={tooltip ? 0 : undefined}
      {...props}
    >
      {Icon ? <Icon className={cn('size-3.5', spin && 'animate-spin')} aria-hidden /> : null}
      {children}
    </span>
  );
  if (!tooltip) return chip;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
      <TooltipContent className="max-w-xs">{tooltip}</TooltipContent>
    </Tooltip>
  );
}
