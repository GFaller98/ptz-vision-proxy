import { ListRestart, Loader2 } from 'lucide-react';

import type { Camera } from '@/api/types';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { SaveViewCard } from '@/features/virtual-presets/save-view-card';

import { PresetCard } from './preset-card';
import { useDiscover } from './use-camera-actions';
import { useCameraJob } from './use-camera-job';

/** The camera's presets as cards. Cameras without presets of their own get a "Save current view" card first. */
export function PresetsSection({ camera }: { camera: Camera }) {
  const { running } = useCameraJob(camera.id);
  const discover = useDiscover(camera);
  const presets = camera.presets ?? [];
  const virtual = camera.presets_mode === 'virtual';
  const ready = presets.filter((p) => p.setup === 'ready').length;

  return (
    <section aria-labelledby="presets-heading" className="grid gap-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 id="presets-heading" className="text-base font-semibold">
            Presets
          </h2>
          <p className="text-sm text-muted-foreground">
            {presets.length === 0
              ? virtual
                ? 'This camera keeps no presets. Save views here and Frigate sees them as presets.'
                : 'Presets come from the camera.'
              : `${ready} of ${presets.length} ready. Each preset is corrected onto its saved view when Frigate calls it.`}
          </p>
        </div>
        {!virtual ? (
          <Button variant="ghost" size="sm" onClick={() => discover.mutate()} disabled={discover.isPending}>
            {discover.isPending ? <Loader2 className="animate-spin" /> : <ListRestart />}
            Reload presets
          </Button>
        ) : null}
      </div>

      {presets.length === 0 && !virtual ? (
        <EmptyState
          icon={ListRestart}
          title="No presets loaded"
          description="Create the presets in the camera's own app, then reload them here."
          actions={
            <Button onClick={() => discover.mutate()} disabled={discover.isPending}>
              {discover.isPending ? <Loader2 className="animate-spin" /> : null}
              Reload presets
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {virtual ? <SaveViewCard camera={camera} disabled={running || !camera.enabled} /> : null}
          {presets.map((preset) => (
            <PresetCard key={preset.id} camera={camera} preset={preset} busy={running} />
          ))}
        </div>
      )}
    </section>
  );
}
