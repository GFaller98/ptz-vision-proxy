import { useRef, useState } from 'react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export interface TruncatedTextProps {
  /** Full text. Truncation is visual only; this is what the tooltip shows. */
  text: string;
  className?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  /** Second line inside the tooltip. */
  detail?: string;
}

/**
 * One-line text that reveals itself on hover when it does not fit.
 *
 * Model names and preset names often differ only at the end, which is exactly
 * what a CSS ellipsis hides. The overflow is measured when the tooltip is
 * asked to open, so a label that fits never shows one and nothing is measured
 * while lists just sit there.
 *
 * It carries its own TooltipProvider so it works in any surface (popovers,
 * table cells, cards) without the caller wiring one up.
 */
export function TruncatedText({ text, className, side = 'top', detail }: TruncatedTextProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip
        open={open}
        onOpenChange={(next) => {
          const node = ref.current;
          // +1 absorbs sub-pixel rounding, which would otherwise mark almost
          // every label as overflowing at fractional zoom levels.
          const overflowing = !!node && node.scrollWidth > node.clientWidth + 1;
          setOpen(next && overflowing);
        }}
      >
        <TooltipTrigger asChild>
          <span ref={ref} className={cn('block truncate', className)}>
            {text}
          </span>
        </TooltipTrigger>
        <TooltipContent side={side} className="max-w-sm">
          <p className="text-balance">{text}</p>
          {detail ? <p className="mt-0.5 opacity-70">{detail}</p> : null}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
