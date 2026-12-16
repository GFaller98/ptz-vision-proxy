import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, ImageOff, Loader2, RotateCw, Target } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { apiFetch, errorMessage } from '@/api/client';
import { useAlign } from '@/api/mutations/jobs';
import { camerasQuery, presetQuery } from '@/api/queries';
import type { Alignment, CheckResult } from '@/api/types';
import { ErrorState } from '@/components/error-state';
import { FrameViewer, type Size } from '@/components/frame-viewer';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { fmtPct, fmtPx, fmtSignedPx } from '@/lib/format';
import { lightingInfo } from '@/lib/lighting';
import { cn } from '@/lib/utils';

import { CompareMarks } from './compare-overlay';
import { asMeasurement, isMeasured, type Measurement } from './measurement';

export interface CompareDialogProps {
  cameraId: string;
  presetId: string;
  /** The result the user clicked on, shown until "Check again" replaces it. */
  initial?: Alignment | CheckResult;
  open: boolean;
  onOpenChange(open: boolean): void;
}

/**
 * The saved view of a preset laid over a fresh picture, with the measured offset, the landmarks found and
 * missed, and the correction the camera needs. Opened from a dashboard tile.
 */
export function CompareDialog({ cameraId, presetId, initial, open, onOpenChange }: CompareDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        {open ? (
          <CompareBody
            cameraId={cameraId}
            presetId={presetId}
            initial={initial}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type Blend = 'normal' | 'difference';

function CompareBody({
  cameraId,
  presetId: initialPresetId,
  initial,
  onClose,
}: {
  cameraId: string;
  presetId: string;
  initial?: Alignment | CheckResult;
  onClose: () => void;
}) {
  const { data: camera } = useQuery({
    ...camerasQuery(),
    select: (list) => list.find((c) => c.id === cameraId),
  });
  const presets = (camera?.presets ?? []).filter((preset) => preset.references > 0);

  const [presetId, setPresetId] = useState(initialPresetId);
  const preset = useQuery(presetQuery(presetId));

  const first = asMeasurement(initial);
  // Results per preset: switching presets back and forth shows each one's last check.
  const [results, setResults] = useState<Record<string, Measurement>>(() =>
    first && first.preset_id === initialPresetId ? { [initialPresetId]: first } : {},
  );
  const [blend, setBlend] = useState<Blend>('normal');
  const [opacity, setOpacity] = useState(0.5);
  const [lineUp, setLineUp] = useState(false);

  const check = useMutation({
    mutationKey: ['presets', 'check'],
    mutationFn: (id: string) =>
      apiFetch<CheckResult>(`/api/presets/${encodeURIComponent(id)}/check`, { method: 'POST' }),
    meta: { silent: true },
    onSuccess: (data, id) => setResults((previous) => ({ ...previous, [id]: data })),
  });
  const { mutate: runCheck } = check;

  // Measure on open (when the tile had nothing usable) and whenever another preset is picked.
  const checkedFor = useRef<string | null>(results[presetId] ? presetId : null);
  useEffect(() => {
    if (checkedFor.current === presetId) return;
    checkedFor.current = presetId;
    runCheck(presetId);
  }, [presetId, runCheck]);

  const align = useAlign(presetId, cameraId);
  const shown = results[presetId] ?? null;
  const measured = isMeasured(shown, presetId);
  const checkError = check.isError && check.variables === presetId ? check.error : null;

  const detail = preset.data;
  const master =
    detail?.reference_list.find((reference) => reference.is_master && reference.status === 'active') ??
    detail?.reference_list.find((reference) => reference.status === 'active');
  const frameFromPreset: Size | null = detail?.frame
    ? { width: detail.frame.width, height: detail.frame.height }
    : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle>Compare with the saved view</DialogTitle>
        <DialogDescription>
          {camera?.name ?? 'Camera'}: the saved view of the preset laid over a picture taken now.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Select value={presetId} onValueChange={setPresetId}>
          <SelectTrigger size="sm" className="w-48" aria-label="Preset">
            <SelectValue placeholder="Preset" />
          </SelectTrigger>
          <SelectContent>
            {presets.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
            {presets.every((item) => item.id !== presetId) ? (
              <SelectItem value={presetId}>{detail?.name ?? 'This preset'}</SelectItem>
            ) : null}
          </SelectContent>
        </Select>

        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={blend}
          onValueChange={(value) => value && setBlend(value as Blend)}
          aria-label="How to show the saved view"
        >
          <ToggleGroupItem value="normal" className="px-3">
            Fade
          </ToggleGroupItem>
          <ToggleGroupItem value="difference" className="px-3">
            Difference
          </ToggleGroupItem>
        </ToggleGroup>

        <div className="flex items-center gap-2">
          <Label id="compare-opacity" className="text-xs font-normal text-muted-foreground">
            Saved view
          </Label>
          <Slider
            className="w-28"
            min={0}
            max={0.9}
            step={0.05}
            value={[opacity]}
            onValueChange={([value]) => setOpacity(value ?? 0.5)}
            aria-labelledby="compare-opacity"
          />
        </div>

        <div className="flex items-center gap-2">
          <Switch
            id="compare-line-up"
            size="sm"
            checked={lineUp}
            onCheckedChange={setLineUp}
            disabled={!measured}
          />
          <Label htmlFor="compare-line-up" className="text-xs font-normal text-muted-foreground">
            Shift by the offset
          </Label>
        </div>
      </div>

      {shown ? (
        <ComparePicture
          key={shown.capture_url}
          captureUrl={shown.capture_url}
          frame={frameFromPreset}
          overlay={
            master
              ? {
                  src: master.image_url,
                  opacity,
                  blend,
                  offset: lineUp && measured ? [shown.dx ?? 0, shown.dy ?? 0] : [0, 0],
                }
              : null
          }
          measuring={check.isPending}
          onRetake={() => runCheck(presetId)}
          marks={(frame) => (
            <CompareMarks
              frame={frame}
              saved={detail?.landmark_list ?? []}
              measured={measured ? shown.landmarks : null}
              offset={measured ? { dx: shown.dx ?? 0, dy: shown.dy ?? 0 } : null}
            />
          )}
        />
      ) : checkError ? (
        <ErrorState
          error={checkError}
          title="Could not measure the view"
          onRetry={() => runCheck(presetId)}
          retrying={check.isPending}
        />
      ) : (
        <div className="relative aspect-video w-full overflow-hidden rounded-md" role="status">
          <Skeleton className="size-full rounded-md" />
          <span className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            Taking a picture and measuring
          </span>
        </div>
      )}

      {shown && checkError ? (
        <p className="text-xs text-danger-ink" role="alert">
          The last check failed: {errorMessage(checkError)}. Showing the previous result.
        </p>
      ) : null}

      {shown ? (
        <Legend result={shown} measured={measured} presetName={detail?.name ?? shown.preset_name} />
      ) : null}

      <DialogFooter className="items-center sm:justify-between">
        <Button asChild variant="link" className="px-0">
          <Link to="/presets/$presetId" params={{ presetId }} onClick={onClose}>
            Open studio
            <ArrowUpRight />
          </Link>
        </Button>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="outline" onClick={() => runCheck(presetId)} disabled={check.isPending}>
            <RotateCw className={cn(check.isPending && 'animate-spin')} />
            Check again
          </Button>
          <Button
            disabled={align.isPending}
            onClick={() =>
              align.mutate(
                { skip_goto: false },
                {
                  onSuccess: () => {
                    toast(
                      `Moving ${camera?.name ?? 'the camera'} to “${detail?.name ?? shown?.preset_name ?? 'the preset'}” and aligning`,
                    );
                    onClose();
                  },
                },
              )
            }
          >
            {align.isPending ? <Loader2 className="animate-spin" /> : <Target />}
            Go + align
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

function ComparePicture({
  captureUrl,
  frame,
  overlay,
  measuring,
  onRetake,
  marks,
}: {
  captureUrl: string;
  frame: Size | null;
  overlay: { src: string; opacity: number; blend: Blend; offset: [number, number] } | null;
  measuring: boolean;
  onRetake: () => void;
  marks: (frame: Size) => ReactNode;
}) {
  const [natural, setNatural] = useState<Size | null>(null);
  const [expired, setExpired] = useState(false);
  const size = frame ?? natural ?? { width: 16, height: 9 };

  if (expired) {
    return (
      <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-md bg-stage text-center text-zinc-300">
        <ImageOff className="size-7 text-zinc-500" aria-hidden />
        <p className="text-sm">This picture has expired.</p>
        <Button size="sm" variant="secondary" onClick={onRetake} disabled={measuring}>
          <RotateCw className={cn(measuring && 'animate-spin')} />
          Take a new one
        </Button>
      </div>
    );
  }

  return (
    <div className="relative overflow-hidden rounded-md">
      <FrameViewer
        aria-label="Picture taken now with the saved view on top"
        frame={size}
        base={
          <img
            src={captureUrl}
            alt=""
            draggable={false}
            onLoad={(event) =>
              setNatural({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
            }
            onError={() => setExpired(true)}
            className="absolute inset-0 size-full object-fill select-none"
          />
        }
        overlay={overlay}
      >
        {marks(size)}
      </FrameViewer>
      {measuring ? (
        <span className="absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-md bg-black/60 px-2 py-1 text-xs text-white backdrop-blur-sm">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          Measuring
        </span>
      ) : null}
    </div>
  );
}

function Legend({
  result,
  measured,
  presetName,
}: {
  result: Measurement;
  measured: boolean;
  presetName: string;
}) {
  if (!measured) {
    return (
      <p className="text-sm text-muted-foreground">
        This picture doesn’t match “{presetName}”. {result.reason} The faded picture is the saved view, and
        the dashed boxes are where its landmarks should be.
      </p>
    );
  }
  const matchedState = result.reference_state ? lightingInfo(result.reference_state) : null;
  const StateIcon = matchedState?.icon;
  const within = result.within_tolerance;
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
        <Stat label="Offset">
          <span className="tabular">
            {fmtSignedPx(result.dx)}, {fmtSignedPx(result.dy)}
          </span>
        </Stat>
        <Stat label="Distance">
          <span className={cn('tabular', within ? 'text-success-ink' : 'text-warning-ink')}>
            {fmtPx(result.distance)}
          </span>
          <span className="text-muted-foreground"> / {fmtPx(result.tolerance_px, 0)} tolerance</span>
        </Stat>
        <Stat label="Confidence">
          <span className="tabular">{fmtPct(result.confidence)}</span>
        </Stat>
        <Stat label="Matched">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {StateIcon ? <StateIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : null}
            <span className="truncate">{result.reference ?? matchedState?.label ?? 'Saved view'}</span>
          </span>
        </Stat>
      </dl>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Legend">
        <li className="inline-flex items-center gap-1.5">
          <span className="size-3 rounded-[2px] border-2 border-success" aria-hidden />
          Landmark found
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="size-3 rounded-[2px] border-2 border-dashed border-danger" aria-hidden />
          Not found (saved position)
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="size-3 rounded-[2px] border border-dashed border-muted-foreground" aria-hidden />
          Where it should be
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-3 rounded bg-warning" aria-hidden />
          Correction needed
        </li>
      </ul>
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate font-medium">{children}</dd>
    </div>
  );
}
