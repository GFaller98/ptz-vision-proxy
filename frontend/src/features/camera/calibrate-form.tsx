import { Crosshair, Loader2 } from 'lucide-react';
import { useState } from 'react';

import { useCalibrate } from '@/api/mutations/jobs';
import type { Camera } from '@/api/types';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

import { useCameraJob } from './use-camera-job';

const HERE = '__here__';

/** The preset to calibrate at by default: the first one with a saved view, else the first one. */
function defaultSpot(camera: Camera): string {
  const presets = camera.presets ?? [];
  return (presets.find((p) => p.references > 0) ?? presets[0])?.id ?? HERE;
}

export interface CalibrateFormProps {
  camera: Camera;
  /** Called once the job started. */
  onStarted?: () => void;
  /** Primary button (not calibrated yet) or outline (recalibrate). */
  emphasis?: 'primary' | 'secondary';
  className?: string;
}

/** Where to calibrate, and the button that starts it. */
export function CalibrateForm({ camera, onStarted, emphasis, className }: CalibrateFormProps) {
  const calibrate = useCalibrate(camera.id);
  const [spot, setSpot] = useState(() => defaultSpot(camera));
  const presets = camera.presets ?? [];
  const { running } = useCameraJob(camera.id);
  const calibrated = Boolean(camera.calibration);
  const primary = emphasis ? emphasis === 'primary' : !calibrated;

  return (
    <div className={cn('grid gap-3', className)}>
      <div className="grid gap-1.5">
        <Label htmlFor={`calibrate-spot-${camera.id}`} className="text-xs text-muted-foreground">
          Calibrate at
        </Label>
        <Select value={spot} onValueChange={setSpot}>
          <SelectTrigger id={`calibrate-spot-${camera.id}`} size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {presets.map((preset) => (
              <SelectItem key={preset.id} value={preset.id}>
                {preset.name}
              </SelectItem>
            ))}
            <SelectItem value={HERE}>Where it points now</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          Pick a spot with detail that stays still, not sky or a plain wall.
        </p>
      </div>
      <Button
        variant={primary ? 'default' : 'outline'}
        size="sm"
        disabled={running || calibrate.isPending || !camera.enabled}
        onClick={() =>
          calibrate.mutate({ presetId: spot === HERE ? null : spot }, { onSuccess: () => onStarted?.() })
        }
      >
        {calibrate.isPending ? <Loader2 className="animate-spin" /> : <Crosshair />}
        {calibrated ? 'Recalibrate' : 'Start calibration'}
      </Button>
    </div>
  );
}
