import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

/**
 * Standard page body: centred, padded, sections 24 px apart. Full-bleed screens (the preset studio) skip it
 * and fill the shell's main area instead (it is a flex column with min-h-0).
 */
export function PageContainer({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('mx-auto flex w-full max-w-[1600px] flex-col gap-6 p-4 md:p-6', className)}
      {...props}
    />
  );
}
