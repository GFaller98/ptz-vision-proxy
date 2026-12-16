import type { CatalogModel, DetectCandidate } from '@/api/types';
import { cn } from '@/lib/utils';

import { CONFIDENCE_LABEL } from './camera-form';

const STATUS_LABEL: Record<CatalogModel['status'], string> = {
  tested: 'Tested',
  unverified: 'Unverified',
  fallback: 'Generic',
};

export function StatusBadge({ status, className }: { status: CatalogModel['status']; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-1.5 py-px text-[11px] leading-4 font-medium',
        status === 'tested'
          ? 'border-success/30 bg-success-bg text-success-ink'
          : 'border-border bg-muted text-muted-foreground',
        className,
      )}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

export function ConfidenceBadge({
  confidence,
  className,
}: {
  confidence: DetectCandidate['confidence'];
  className?: string;
}) {
  const tone = {
    high: 'border-success/30 bg-success-bg text-success-ink',
    medium: 'border-info/30 bg-info-bg text-info-ink',
    low: 'border-warning/30 bg-warning-bg text-warning-ink',
  }[confidence];
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-1.5 py-px text-[11px] leading-4 font-medium whitespace-nowrap',
        tone,
        className,
      )}
    >
      {CONFIDENCE_LABEL[confidence]}
    </span>
  );
}
