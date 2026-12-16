import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { camerasQuery } from '@/api/queries/cameras';
import { PageContainer } from '@/components/page-container';
import { PageHeader } from '@/components/page-header';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useLocalStorage } from '@/lib/use-local-storage';

import { ActivityFeed } from './activity-feed';
import type { LevelFilter } from './events-model';

export interface ActivityPageProps {
  /** 'camera': inside the camera layout (/cameras/$cameraId/activity); 'global': /activity. */
  mode: 'camera' | 'global';
  /** Camera mode: the camera. Global mode: the camera filter from ?camera=, if any. */
  cameraId?: string;
}

const ALL = '__all__';

const isLevel = (value: unknown): LevelFilter | undefined =>
  value === 'all' || value === 'problems' ? value : undefined;

function LevelToggle({ value, onChange }: { value: LevelFilter; onChange: (value: LevelFilter) => void }) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={value}
      onValueChange={(next) => {
        const level = isLevel(next);
        if (level) onChange(level);
      }}
      aria-label="Which events"
    >
      <ToggleGroupItem value="all">All</ToggleGroupItem>
      <ToggleGroupItem value="problems">Warnings and errors</ToggleGroupItem>
    </ToggleGroup>
  );
}

function CameraFilter({ cameraId }: { cameraId?: string }) {
  const navigate = useNavigate();
  const { data: cameras } = useQuery(camerasQuery());
  return (
    <Select
      value={cameraId ?? ALL}
      onValueChange={(value) =>
        void navigate({ to: '/activity', search: { camera: value === ALL ? undefined : value } })
      }
    >
      <SelectTrigger size="sm" className="w-48" aria-label="Camera">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>All cameras</SelectItem>
        {(cameras ?? []).map((camera) => (
          <SelectItem key={camera.id} value={camera.id}>
            {camera.name}
          </SelectItem>
        ))}
        {cameraId && cameras && !cameras.some((c) => c.id === cameraId) ? (
          <SelectItem value={cameraId}>Deleted camera</SelectItem>
        ) : null}
      </SelectContent>
    </Select>
  );
}

/** Everything the app did, newest first: for one camera, or for all cameras with a camera filter. */
export function ActivityPage({ mode, cameraId }: ActivityPageProps) {
  const [level, setLevel] = useLocalStorage<LevelFilter>('ptz.activityLevel', 'all', isLevel);

  if (mode === 'camera') {
    return (
      <section aria-label="Activity" className="mx-auto grid w-full max-w-3xl gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            Alignments, calibrations and changes for this camera.
          </p>
          <LevelToggle value={level} onChange={setLevel} />
        </div>
        <ActivityFeed key={`${cameraId}:${level}`} cameraId={cameraId} level={level} />
      </section>
    );
  }

  return (
    <PageContainer className="max-w-3xl">
      <PageHeader
        title="Activity"
        description="What the app and Frigate did, newest first."
        actions={
          <>
            <CameraFilter cameraId={cameraId} />
            <LevelToggle value={level} onChange={setLevel} />
          </>
        }
      />
      <ActivityFeed
        key={`${cameraId ?? ALL}:${level}`}
        cameraId={cameraId}
        level={level}
        showCamera={!cameraId}
      />
    </PageContainer>
  );
}
