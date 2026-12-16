import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { Cctv, Crosshair, FlaskConical, Plus, ScanEye, SunMoon } from 'lucide-react';

import { qk } from '@/api/keys';
import { camerasQuery, settingsQuery } from '@/api/queries';
import type { Alignment, Camera } from '@/api/types';
import { ErrorState } from '@/components/error-state';
import { PageContainer } from '@/components/page-container';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AddCameraDialog } from '@/features/add-camera/add-camera-dialog';
import { CompareDialog } from '@/features/compare/compare-dialog';

import { CameraTile, TileSkeleton } from './camera-tile';
import { fleetSummary, matchesFilter, useFleetStatus, type DashboardFilter } from './camera-status';
import { PictureRefreshSelect } from './picture-refresh-select';
import { effectiveRefresh, usePictureRefresh } from './picture-refresh';
import { liveVideoSupported } from '@/components/snapshot/use-live-video';

const route = getRouteApi('/_app/');

const GRID = 'grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4';

export function DashboardPage() {
  const search = route.useSearch();
  const navigate = useNavigate();
  const cameras = useQuery(camerasQuery());
  const list = cameras.data ?? [];

  const setSearch = (patch: Partial<typeof search>) =>
    void navigate({ to: '/', search: (prev) => ({ ...prev, ...patch }), replace: true });
  const openAdd = (driver?: string) =>
    void navigate({ to: '/', search: (prev) => ({ ...prev, add: 1 as const, driver }) });

  return (
    <PageContainer>
      {cameras.isPending ? (
        <>
          <PageHeader title="Cameras" />
          <div className={GRID}>
            <TileSkeleton />
            <TileSkeleton />
            <TileSkeleton />
          </div>
        </>
      ) : cameras.isError && list.length === 0 ? (
        <>
          <PageHeader title="Cameras" />
          <ErrorState
            error={cameras.error}
            title="Could not load the cameras"
            onRetry={() => void cameras.refetch()}
            retrying={cameras.isFetching}
          />
        </>
      ) : list.length === 0 ? (
        <Welcome onAdd={openAdd} />
      ) : (
        <Fleet
          cameras={list}
          filter={search.filter ?? 'all'}
          compareCameraId={search.compare ? search.camera : undefined}
          onFilter={(filter) => setSearch({ filter: filter === 'all' ? undefined : filter })}
          onAdd={() => openAdd()}
          onCompare={(cameraId, presetId) =>
            void navigate({ to: '/', search: (prev) => ({ ...prev, compare: presetId, camera: cameraId }) })
          }
        />
      )}

      <AddCameraDialog
        open={search.add === 1}
        defaultDriver={search.driver}
        onOpenChange={(open) => {
          if (!open) setSearch({ add: undefined, driver: undefined });
        }}
      />
      {search.compare && search.camera ? (
        <CompareFromSearch
          cameraId={search.camera}
          presetId={search.compare}
          onClose={() => setSearch({ compare: undefined, camera: undefined })}
        />
      ) : null}
    </PageContainer>
  );
}

function Fleet({
  cameras,
  filter,
  compareCameraId,
  onFilter,
  onAdd,
  onCompare,
}: {
  cameras: Camera[];
  filter: DashboardFilter;
  compareCameraId: string | undefined;
  onFilter: (filter: DashboardFilter) => void;
  onAdd: () => void;
  onCompare: (cameraId: string, presetId: string) => void;
}) {
  const status = useFleetStatus(cameras);
  const [stored] = usePictureRefresh();
  const liveAvailable =
    liveVideoSupported() && cameras.some((camera) => camera.enabled && camera.live_preview);
  const refresh = effectiveRefresh(stored, liveAvailable);
  const shown = cameras.filter((camera) => matchesFilter(status.tones.get(camera.id), filter));

  return (
    <>
      <PageHeader
        title="Cameras"
        description={<span className="tabular">{fleetSummary(status)}</span>}
        actions={
          <>
            <PictureRefreshSelect liveAvailable={liveAvailable} />
            <Button size="sm" onClick={onAdd}>
              <Plus />
              Add camera
            </Button>
          </>
        }
      />

      {cameras.length > 1 ? (
        <Tabs value={filter} onValueChange={(value) => onFilter(value as DashboardFilter)}>
          <TabsList aria-label="Filter cameras">
            <FilterTab value="all" label="All" count={status.counts.all} />
            <FilterTab value="attention" label="Needs attention" count={status.counts.attention} />
            <FilterTab value="moving" label="Moving" count={status.counts.moving} />
          </TabsList>
        </Tabs>
      ) : null}

      {shown.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center">
          <p className="text-sm text-muted-foreground">
            {filter === 'moving' ? 'No camera is moving right now.' : 'No camera needs attention.'}
          </p>
          <Button variant="outline" size="sm" onClick={() => onFilter('all')}>
            Show all cameras
          </Button>
        </div>
      ) : (
        <div className={GRID}>
          {shown.map((camera, index) => (
            <CameraTile
              key={camera.id}
              camera={camera}
              index={index}
              count={shown.length}
              refresh={refresh}
              comparing={compareCameraId === camera.id}
              onCompare={onCompare}
            />
          ))}
        </div>
      )}
    </>
  );
}

function FilterTab({ value, label, count }: { value: DashboardFilter; label: string; count: number }) {
  return (
    <TabsTrigger value={value} className="gap-1.5">
      {label}
      <span className="tabular rounded-full bg-muted-foreground/15 px-1.5 text-[11px] leading-4 font-medium">
        {count}
      </span>
    </TabsTrigger>
  );
}

/** Opens Compare with what the tile last measured for that preset, so the dialog shows a result at once. */
function CompareFromSearch({
  cameraId,
  presetId,
  onClose,
}: {
  cameraId: string;
  presetId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const cached = queryClient.getQueryData<Alignment>(qk.alignment(cameraId));
  const initial =
    cached && (cached.state === 'measured' || cached.state === 'no_match') && cached.preset_id === presetId
      ? cached
      : undefined;
  return (
    <CompareDialog
      open
      cameraId={cameraId}
      presetId={presetId}
      initial={initial}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    />
  );
}

const STEPS = [
  { icon: Crosshair, title: 'Calibrate once', text: 'The app measures how the camera moves.' },
  { icon: ScanEye, title: 'Save the exact view', text: 'Pick a few landmarks for each preset.' },
  {
    icon: SunMoon,
    title: 'Day and night',
    text: 'Frigate calls a preset; the app nudges it back on target.',
  },
];

/** First run: what the app does and how to start. */
function Welcome({ onAdd }: { onAdd: (driver?: string) => void }) {
  const settings = useQuery(settingsQuery());
  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col items-center gap-8 py-10 text-center md:py-16">
      <div className="flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <Cctv className="size-7" aria-hidden />
      </div>
      <div className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">
          Keep your PTZ cameras on the exact spot
        </h1>
        <p className="text-sm text-pretty text-muted-foreground">
          Add a camera, calibrate it once and save the exact view for each preset. From then on the app nudges
          the camera back onto that view every time Frigate (or you) calls the preset: by day, under street
          lamps and in infrared.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={() => onAdd()}>
          <Plus />
          Add your first camera
        </Button>
        {settings.data?.simulation_enabled ? (
          <Button variant="outline" onClick={() => onAdd('simulation')}>
            <FlaskConical />
            Try a simulated camera
          </Button>
        ) : null}
      </div>
      <ul className="grid w-full gap-3 text-left sm:grid-cols-3">
        {STEPS.map(({ icon: Icon, title, text }) => (
          <li key={title} className="rounded-xl border bg-card p-4">
            <Icon className="size-4 text-muted-foreground" aria-hidden />
            <p className="mt-2 text-sm font-medium">{title}</p>
            <p className="mt-1 text-xs text-muted-foreground">{text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
