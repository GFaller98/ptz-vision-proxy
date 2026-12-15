import { FlaskConical } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';

import { apiFetch } from '@/api/client';
import { qk } from '@/api/keys';
import { useSimulate } from '@/api/mutations/jobs';
import type { Camera, LightingState, SimulateResult } from '@/api/types';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { isLightingState, LIGHTING_STATES, lightingInfo } from '@/lib/lighting';

export interface SimulatorCardProps {
  camera: Camera;
  /** What the live picture shows now (from the snapshot's lighting headers), when known. */
  liveLighting?: LightingState;
}

/**
 * Simulated cameras only: switch the lighting to try day and night views, or mount the camera upside down to
 * test calibration. The card reads the simulator's state from the server and updates it from each change.
 */
export function SimulatorCard({ camera, liveLighting }: SimulatorCardProps) {
  const simulate = useSimulate(camera.id);
  const { data: state } = useQuery({
    queryKey: qk.simulator(camera.id),
    queryFn: ({ signal }) =>
      apiFetch<SimulateResult>(`/api/cameras/${encodeURIComponent(camera.id)}/simulate`, { signal }),
  });
  const current = state?.lighting ?? liveLighting ?? null;
  const inverted = state?.inverted ?? false;

  return (
    <Card className="gap-3 border-info/30 bg-info-bg/30 py-4">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-sm">
          <FlaskConical className="size-4 text-info" aria-hidden />
          Simulator
        </CardTitle>
        <CardDescription className="text-xs">Change what the simulated camera sees.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 px-4">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={current ?? ''}
          className="w-full"
          aria-label="Simulated lighting"
          disabled={simulate.isPending}
          onValueChange={(value) => {
            if (!isLightingState(value)) return;
            simulate.mutate(
              { lighting: value },
              {
                onSuccess: (result) => {
                  toast.success(`Simulated lighting: ${lightingInfo(result.lighting).label}`);
                },
              },
            );
          }}
        >
          {LIGHTING_STATES.map((state) => {
            const Icon = state.icon;
            return (
              <ToggleGroupItem
                key={state.id}
                value={state.id}
                aria-label={state.label}
                className="flex-1 gap-1.5"
              >
                <Icon aria-hidden />
                <span className="text-xs">{state.short}</span>
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={`sim-inverted-${camera.id}`} className="text-sm font-normal">
            Mounted upside down
          </Label>
          <Switch
            id={`sim-inverted-${camera.id}`}
            checked={inverted}
            disabled={simulate.isPending || !state}
            onCheckedChange={(checked) => simulate.mutate({ inverted: checked })}
          />
        </div>
      </CardContent>
    </Card>
  );
}
