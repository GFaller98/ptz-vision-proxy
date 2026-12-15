import { AlertTriangle, Check, ChevronDown, Radar, SearchX, X } from 'lucide-react';
import { useState } from 'react';

import type { DetectCandidate, DetectResult } from '@/api/types';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

import { ConfidenceBadge } from './badges';

type Probe = DetectResult['probes'][number];

const PROBE_LABEL: Record<Probe['result'], string> = {
  onvif: 'ONVIF',
  auth_required: 'asks for a password',
  open: 'open',
  closed: 'closed',
  timeout: 'no answer',
  not_onvif: 'not ONVIF',
};

export function DetectProgress({ ports, onCancel }: { ports: number[]; onCancel(): void }) {
  const [startedAt] = useState(() => Date.now());
  const now = useNow(1000);
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-3 rounded-md border border-dashed px-3 py-2.5 text-sm"
    >
      <span className="relative flex size-4 shrink-0 items-center justify-center">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-info/40" />
        <Radar className="relative size-4 text-info" aria-hidden />
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        Checking ONVIF ports {ports.join(', ')}…
      </span>
      <span className="font-mono text-xs text-muted-foreground tabular-nums">{seconds} s</span>
      <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function deviceLine(device: DetectResult['device']): string | null {
  if (!device) return null;
  const name = [device.manufacturer, device.model].filter(Boolean).join(' ');
  const firmware = device.firmware ? `firmware ${device.firmware}` : null;
  return [name || null, firmware].filter(Boolean).join(' · ') || null;
}

function CandidateCard({
  candidate,
  selected,
  showDistinguish,
  onSelect,
}: {
  candidate: DetectCandidate;
  selected: boolean;
  showDistinguish: boolean;
  onSelect(): void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'group flex w-full items-start gap-3 rounded-md border bg-card px-3 py-2.5 text-left transition-colors outline-none',
        'hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50',
        selected && 'border-primary bg-accent/40 ring-1 ring-primary',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
          selected ? 'border-primary bg-primary text-primary-foreground' : 'border-input',
        )}
      >
        {selected ? <Check className="size-3" /> : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{candidate.label}</span>
          <ConfidenceBadge confidence={candidate.confidence} />
        </span>
        {candidate.reasons.length > 0 ? (
          <span className="text-xs text-muted-foreground">{candidate.reasons.join(' · ')}</span>
        ) : null}
        {showDistinguish && candidate.distinguish ? (
          <span className="text-xs text-muted-foreground italic">{candidate.distinguish}</span>
        ) : null}
      </span>
    </button>
  );
}

/** What detection found: candidate cards to pick from, the device identity, port results and warnings. */
export function DetectResults({
  result,
  selected,
  onSelect,
  onDismiss,
}: {
  result: DetectResult;
  selected: string | undefined;
  onSelect(candidate: DetectCandidate): void;
  onDismiss(): void;
}) {
  const [details, setDetails] = useState(false);
  const device = deviceLine(result.device);
  const found = result.candidates.length > 0;
  return (
    <section aria-label="Detection result" className="flex flex-col gap-2.5">
      <div className="flex items-start gap-2">
        {found ? (
          <Radar className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
        ) : (
          <SearchX className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-medium">
            {found
              ? result.candidates.length === 1
                ? 'Found a camera'
                : 'Pick the model that matches'
              : `No camera identified at ${result.host}`}
          </p>
          <p className="text-xs text-muted-foreground">
            {device ?? (found ? 'The camera did not say what it is.' : 'Pick the model in the list below.')}
            {' · '}
            {(result.elapsed_ms / 1000).toFixed(1)} s
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground"
          aria-label="Clear the detection result"
          onClick={onDismiss}
        >
          <X className="size-4" />
        </Button>
      </div>

      {found ? (
        <div role="radiogroup" aria-label="Detected models" className="flex flex-col gap-2">
          {result.candidates.map((candidate) => (
            <CandidateCard
              key={candidate.catalog_id}
              candidate={candidate}
              selected={selected === candidate.catalog_id}
              showDistinguish={result.candidates.length > 1}
              onSelect={() => onSelect(candidate)}
            />
          ))}
        </div>
      ) : null}

      {result.warnings.length > 0 ? (
        <ul className="flex flex-col gap-1 rounded-md bg-warning-bg px-3 py-2 text-xs text-warning-ink">
          {result.warnings.map((warning) => (
            <li key={warning} className="flex gap-2">
              <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
              <span>{warning}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <Collapsible open={details} onOpenChange={setDetails}>
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <ChevronDown
              className={cn('size-3.5 transition-transform', details && 'rotate-180')}
              aria-hidden
            />
            Ports checked
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {result.probes.map((probe) => (
              <li
                key={probe.port}
                className={cn(
                  'rounded border px-1.5 py-0.5 font-mono text-[11px]',
                  probe.result === 'onvif' || probe.result === 'open'
                    ? 'border-success/30 bg-success-bg text-success-ink'
                    : probe.result === 'auth_required'
                      ? 'border-warning/30 bg-warning-bg text-warning-ink'
                      : 'text-muted-foreground',
                )}
              >
                {probe.port} {PROBE_LABEL[probe.result]}
                {probe.ms != null ? ` · ${probe.ms} ms` : ''}
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
