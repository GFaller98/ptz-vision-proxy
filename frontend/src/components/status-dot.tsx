import { TONE_META, type Tone } from '@/lib/tone';
import { cn } from '@/lib/utils';

/** Small coloured dot for a camera's tone. Has a text label for screen readers. */
export function StatusDot({ tone, className, label }: { tone: Tone; className?: string; label?: string }) {
  return (
    <span className={cn('relative inline-flex size-2 shrink-0 rounded-full', TONE_META[tone].dot, className)}>
      <span className="sr-only">{label ?? TONE_META[tone].label}</span>
    </span>
  );
}
