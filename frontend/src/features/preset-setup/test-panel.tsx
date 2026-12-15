import { Crosshair, History, Loader2, ScanSearch } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ago, fmtPct, fmtSignedPx, fmtPx } from '@/lib/format';
import { lightingInfo } from '@/lib/lighting';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

import { useStudio, type TestEntry } from './studio-context';
import { statusInfo, useStudioTests } from './use-studio-tests';

const TONE = {
  success: 'bg-success-bg text-success-ink',
  warning: 'bg-warning-bg text-warning-ink',
  danger: 'bg-danger-bg text-danger-ink',
  muted: 'bg-muted text-muted-foreground',
} as const;

export function VerdictChip({
  label,
  tone,
  className,
}: {
  label: string;
  tone: keyof typeof TONE;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
        TONE[tone],
        className,
      )}
    >
      {label}
    </span>
  );
}

export function StatusChip({ status, className }: { status: string | null | undefined; className?: string }) {
  const info = statusInfo(status);
  return <VerdictChip label={info.label} tone={info.tone} className={className} />;
}

/**
 * The Test tab: move the camera to the preset and fine-align it, or measure without moving. The last five
 * results stay listed with their offsets and the sample that matched.
 */
export function TestPanel() {
  const { preset, tests, hasMaster } = useStudio();
  const { runAlign, runCheck, checking, aligning, busy } = useStudioTests();
  const now = useNow(5_000);
  const last = preset.last_result as { source?: string; message?: string };

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={runAlign} disabled={busy || aligning}>
          {aligning ? <Loader2 className="animate-spin" /> : <Crosshair />}
          Go + align
        </Button>
        <Button variant="outline" onClick={runCheck} disabled={busy || checking || !hasMaster}>
          {checking ? <Loader2 className="animate-spin" /> : <ScanSearch />}
          Check
        </Button>
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">
        Go + align sends the camera to the preset and corrects it. Check measures the live view without
        moving.
      </p>

      {preset.last_run_at ? (
        <div className="rounded-lg border bg-card px-3 py-2.5 text-sm">
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Last alignment</span>
            <StatusChip status={preset.last_status} />
            <span className="ml-auto text-xs text-muted-foreground">
              {ago(preset.last_run_at, now)}
              {last.source === 'frigate' ? ' · from Frigate' : ''}
            </span>
          </div>
          {last.message ? <p className="mt-1 text-xs text-muted-foreground">{last.message}</p> : null}
        </div>
      ) : null}

      <section aria-label="Results">
        <h3 className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <History className="size-3.5" />
          This session
        </h3>
        {tests.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            Results of Go + align and Check show here.
          </p>
        ) : (
          <ol className="flex flex-col gap-2">
            {tests.map((entry) => (
              <TestRow key={entry.id} entry={entry} now={now} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function TestRow({ entry, now }: { entry: TestEntry; now: number }) {
  const { save, nowState } = useStudio();
  const borrowed =
    entry.liveState && entry.referenceState && entry.liveState !== entry.referenceState
      ? entry.liveState
      : null;
  const tone = entry.ok ? 'success' : entry.distance === null ? 'danger' : 'warning';
  return (
    <li className="rounded-lg border bg-card px-3 py-2.5 text-sm" data-test-entry={entry.kind}>
      <div className="flex items-center gap-2">
        <span
          className={cn('inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium', TONE[tone])}
        >
          {entry.kind === 'check' ? 'Check' : 'Go + align'}
        </span>
        <span className="tabular font-medium">{entry.distance !== null ? fmtPx(entry.distance) : '–'}</span>
        <span className="ml-auto text-xs text-muted-foreground">{ago(entry.at, now)}</span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{entry.message}</p>
      {entry.dx !== null && entry.dy !== null ? (
        <p className="tabular mt-1 text-xs text-muted-foreground">
          {fmtSignedPx(entry.dx)} horizontal · {fmtSignedPx(entry.dy)} vertical
          {entry.confidence !== null ? ` · confidence ${fmtPct(entry.confidence)}` : ''}
        </p>
      ) : null}
      {entry.reference ? (
        <p className="mt-1 flex items-center gap-1 text-xs">
          {entry.referenceState
            ? (() => {
                const Icon = lightingInfo(entry.referenceState).icon;
                return <Icon className="size-3.5 text-muted-foreground" />;
              })()
            : null}
          Matched “{entry.reference}”
        </p>
      ) : null}
      {borrowed && entry.referenceState ? (
        <div className="mt-2 rounded-md bg-warning-bg px-2 py-1.5 text-xs text-warning-ink">
          Matched with a {lightingInfo(entry.referenceState).label} sample. Save a{' '}
          {lightingInfo(borrowed).label} view for better accuracy.
          {nowState === borrowed ? (
            <Button
              size="xs"
              variant="outline"
              className="mt-1.5 flex"
              onClick={() => void save.saveView()}
              disabled={save.saving}
            >
              Save this view
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
