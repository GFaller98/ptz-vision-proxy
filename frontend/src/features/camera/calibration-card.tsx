import { ChevronDown, Crosshair, Loader2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import type { Camera } from '@/api/types';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ago } from '@/lib/format';
import { cn } from '@/lib/utils';

import { CalibrateForm } from './calibrate-form';
import { useApplyRecommendedTolerance } from './use-camera-actions';

const pair = (values: number[]) => values.map((v) => Math.round(v * 10) / 10).join(' / ');

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular text-right font-medium">{children}</dd>
    </div>
  );
}

/** Calibration summary, details on demand, tolerance and the calibrate button. */
export function CalibrationCard({ camera }: { camera: Camera }) {
  const calibration = camera.calibration;
  const [open, setOpen] = useState(false);
  const [recalibrating, setRecalibrating] = useState(false);
  const applyTolerance = useApplyRecommendedTolerance(camera.id);
  const tolerance = camera.settings.tolerance_px;

  if (!calibration) {
    return (
      <Card className="gap-3 py-4">
        <CardHeader className="px-4">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Crosshair className="size-4 text-muted-foreground" aria-hidden />
            Calibration
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 px-4 text-sm">
          <p className="text-xs text-muted-foreground">
            About 30 small moves (1 to 4 minutes) teach the app how the motors move the picture. Any mounting
            works, upside down included.
          </p>
          <CalibrateForm camera={camera} />
        </CardContent>
      </Card>
    );
  }

  const recommended = calibration.recommended_tolerance_px;
  const notes = [
    calibration.overlay_cells ? 'The on-screen clock was found and is ignored.' : null,
    calibration.min_command_px[0]
      ? `The camera ignores moves under about ${pair(calibration.min_command_px)} px, so smaller corrections take two steps.`
      : null,
  ].filter(Boolean);

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Crosshair className="size-4 text-muted-foreground" aria-hidden />
          Calibration
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-3 px-4 text-sm">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-muted/60 px-3 py-2">
            <div className="text-xs text-muted-foreground">Precision</div>
            <div className="tabular text-base font-semibold">±{calibration.expected_precision_px} px</div>
          </div>
          <div className="rounded-lg bg-muted/60 px-3 py-2">
            <div className="text-xs text-muted-foreground">Tolerance</div>
            <div className="tabular text-base font-semibold">{tolerance} px</div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Alignment stops when the view is within {tolerance} px of the saved spot. Calibrated{' '}
          {ago(calibration.calibrated_at)}.
        </p>
        {Math.round(tolerance) !== recommended ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2">
            <span className="text-xs">Recommended for this camera: {recommended} px</span>
            <Button
              size="xs"
              variant="secondary"
              onClick={() => applyTolerance.mutate()}
              disabled={applyTolerance.isPending}
            >
              {applyTolerance.isPending ? <Loader2 className="animate-spin" /> : null}
              Use recommended
            </Button>
          </div>
        ) : null}

        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="-mx-2 h-7 w-[calc(100%+1rem)] justify-between px-2 text-xs"
            >
              Measured details
              <ChevronDown
                className={cn('size-3.5 transition-transform', open && 'rotate-180')}
                aria-hidden
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <dl className="mt-1 divide-y text-xs">
              <Stat label="Mounting">{calibration.directions || calibration.mounting}</Stat>
              <Stat label="Gear slack">{pair(calibration.backlash_px)} px</Stat>
              <Stat label="Smallest step">{pair(calibration.min_step_px)} px</Stat>
              <Stat label="Repeatability">{pair(calibration.repeatability_px)} px</Stat>
              {calibration.motion_latency_s !== null ? (
                <Stat label="Motion latency">{calibration.motion_latency_s} s</Stat>
              ) : null}
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">Pairs are pan / tilt. {notes.join(' ')}</p>
          </CollapsibleContent>
        </Collapsible>

        {recalibrating ? (
          <CalibrateForm camera={camera} emphasis="secondary" onStarted={() => setRecalibrating(false)} />
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setRecalibrating(true)}
            disabled={!camera.enabled}
          >
            Recalibrate…
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
