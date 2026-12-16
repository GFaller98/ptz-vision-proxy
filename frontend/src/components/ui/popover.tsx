import * as React from 'react';
import { Popover as PopoverPrimitive } from 'radix-ui';

import { cn } from '@/lib/utils';

function Popover({ modal = false, ...props }: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  // Non-modal on purpose. A modal popover opened inside a dialog or sheet
  // disables pointer events on everything behind it, so the sheet stops
  // scrolling while the popover is open. The dialog's scroll lock would
  // then block wheel and touch scrolling inside the portaled popover, which
  // PopoverContent solves by keeping those events from reaching the lock
  // (shadcn-ui/ui discussion 4175).
  return <PopoverPrimitive.Root data-slot="popover" modal={modal} {...props} />;
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverContent({
  className,
  align = 'center',
  sideOffset = 4,
  collisionPadding = 16,
  onWheel,
  onTouchMove,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  // react-remove-scroll (the dialog's scroll lock) listens on the document
  // and prevents wheel and touch scrolling whose target sits outside the
  // dialog content. The popover is portaled outside, so the events must stop
  // before they reach the document for the lists inside it to scroll.
  const stopScrollLock =
    <E extends React.SyntheticEvent>(handler?: (event: E) => void) =>
    (event: E) => {
      handler?.(event);
      event.stopPropagation();
    };
  // collisionPadding matches the app gutter (dialogs keep 1rem margins), so
  // popovers stop at the same edge as the surfaces around them. The
  // available-width/height caps make every popover viewport-aware: content is
  // a column flexbox, so a child with its own overflow (CommandList, picker
  // body) shrinks and scrolls instead of running past the screen.
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        onWheel={stopScrollLock(onWheel)}
        onTouchMove={stopScrollLock(onTouchMove)}
        className={cn(
          'z-50 flex max-h-(--radix-popover-content-available-height) w-72 max-w-(--radix-popover-content-available-width) origin-(--radix-popover-content-transform-origin) flex-col rounded-md border bg-popover p-4 text-popover-foreground shadow-md outline-hidden data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

function PopoverHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div data-slot="popover-header" className={cn('flex flex-col gap-1 text-sm', className)} {...props} />
  );
}

function PopoverTitle({ className, ...props }: React.ComponentProps<'h2'>) {
  return <div data-slot="popover-title" className={cn('font-medium', className)} {...props} />;
}

function PopoverDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="popover-description" className={cn('text-muted-foreground', className)} {...props} />;
}

export {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverAnchor,
  PopoverHeader,
  PopoverTitle,
  PopoverDescription,
};
