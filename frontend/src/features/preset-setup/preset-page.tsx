import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { useCallback, useMemo, useState } from 'react';

import { cameraQuery } from '@/api/queries/cameras';
import { presetQuery } from '@/api/queries/preset';
import type { LightingState, Reference } from '@/api/types';
import type { Size } from '@/components/frame-viewer';
import { useJobWatcher } from '@/components/job/use-job-watcher';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LIGHTING_STATES } from '@/lib/lighting';
import { useShortcut } from '@/lib/shortcuts';
import { useLocalStorage } from '@/lib/use-local-storage';

import { AlignSampleDialog } from './align-sample-dialog';
import { LandmarksPanel } from './landmarks-panel';
import { LIVE_INTERVAL_MS, StudioCanvas } from './studio-canvas';
import {
  StudioContext,
  useStudio,
  type Layer,
  type RailTab,
  type StudioContextValue,
  type TestEntry,
  type Tool,
  type View,
} from './studio-context';
import { NO_SHIFT, sampleShift, type Shift } from './studio-geometry';
import { StudioHeader } from './studio-header';
import { TestPanel } from './test-panel';
import { useDeadZones } from './use-dead-zones';
import { useDeleteLandmark } from './use-preset-mutations';
import { useLiveLighting } from './use-live-lighting';
import { useSaveView } from './use-save-view';
import { entryFromJob } from './use-studio-tests';
import { ViewsPanel } from './views-panel';

const route = getRouteApi('/_app/presets/$presetId');

/** Lighting polls while the canvas shows a saved sample (the live picture is not on screen). */
const BACKGROUND_INTERVAL_MS = 10_000;
const HISTORY = 5;
const DEFAULT_LAYERS: Record<Layer, boolean> = { landmarks: true, deadzones: true, clock: true, match: true };
const STATE_ORDER = new Map(LIGHTING_STATES.map((state, index) => [state.id, index]));

function validLayers(value: unknown): Record<Layer, boolean> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Partial<Record<Layer, unknown>>;
  return Object.fromEntries(
    (Object.keys(DEFAULT_LAYERS) as Layer[]).map((key) => [
      key,
      typeof record[key] === 'boolean' ? record[key] : DEFAULT_LAYERS[key],
    ]),
  ) as Record<Layer, boolean>;
}

function bySlot(a: Reference, b: Reference): number {
  const order = (STATE_ORDER.get(a.state ?? 'day') ?? 0) - (STATE_ORDER.get(b.state ?? 'day') ?? 0);
  return order || Number(b.is_master) - Number(a.is_master);
}

/**
 * The preset studio: one screen where the picture is the workspace. Landmarks, dead zones and saved views are
 * edited on the canvas; the rail on the right has the lighting states (Views), the landmark list and the tests.
 * Nothing waits for a first saved view: tools work on the live picture and save it when they need to.
 */
export function PresetPage({ presetId }: { presetId: string }) {
  const { data: preset } = useSuspenseQuery(presetQuery(presetId));
  const cameraId = preset.camera.id;
  const { data: camera } = useQuery(cameraQuery(cameraId));
  const search = route.useSearch();
  const navigate = route.useNavigate();

  const activeSamples = useMemo(
    () => preset.reference_list.filter((r) => r.status === 'active').sort(bySlot),
    [preset.reference_list],
  );
  const master = activeSamples.find((r) => r.is_master) ?? null;

  const [sampleId, setSampleId] = useState<string | null>(null);
  const requestedView: View = search.view ?? 'live';
  const viewSamples = requestedView === 'live' ? [] : activeSamples.filter((r) => r.state === requestedView);
  const view: View = viewSamples.length ? requestedView : 'live';
  const shownSample =
    view === 'live'
      ? null
      : (viewSamples.find((r) => r.id === sampleId) ??
        viewSamples.find((r) => r.is_master) ??
        viewSamples[0] ??
        null);

  const tool: Tool = search.tool ?? 'select';
  const tab: RailTab = search.tab ?? 'views';

  const setSearch = useCallback(
    (patch: { view?: View; tool?: Tool; tab?: RailTab }) =>
      void navigate({
        search: (previous) => ({
          ...previous,
          ...('view' in patch ? { view: patch.view === 'live' ? undefined : patch.view } : {}),
          ...('tool' in patch ? { tool: patch.tool === 'select' ? undefined : patch.tool } : {}),
          ...('tab' in patch ? { tab: patch.tab === 'views' ? undefined : patch.tab } : {}),
        }),
        replace: true,
      }),
    [navigate],
  );

  const [onion, setOnion] = useState(0);
  const [onionSampleId, setOnionSampleId] = useState<string | null>(null);
  const [layers, setLayers] = useLocalStorage('ptz.studio.layers', DEFAULT_LAYERS, validLayers);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [liveShift, setLiveShift] = useState<Shift | null>(null);
  const [liveSize, setLiveSize] = useState<Size | null>(null);
  const [tests, setTests] = useState<TestEntry[]>([]);

  const addTest = useCallback(
    (entry: TestEntry) =>
      setTests((current) => [entry, ...current.filter((e) => e.id !== entry.id)].slice(0, HISTORY)),
    [],
  );

  // "Save this view" stores into this lighting state; none chosen: the detected one. Kept in the URL, so the
  // dashboard's "Add a Night (lamps) view" link opens the studio with that state chosen.
  const saveTarget = search.slot ?? null;
  const setSaveTarget = useCallback(
    (slot: LightingState | null) =>
      void navigate({ search: (previous) => ({ ...previous, slot: slot ?? undefined }), replace: true }),
    [navigate],
  );
  const save = useSaveView({
    preset,
    target: saveTarget,
    setTarget: setSaveTarget,
    onLiveShift: setLiveShift,
    onNeedsAttention: () => setSearch({ tab: 'views' }),
  });
  const deadZones = useDeadZones(preset);
  const livePaused = save.alignOpen;
  const { nowState, lighting: liveLighting } = useLiveLighting(
    cameraId,
    livePaused ? false : view === 'live' ? LIVE_INTERVAL_MS : BACKGROUND_INTERVAL_MS,
    camera?.enabled !== false,
  );

  useJobWatcher(cameraId, {
    idlePollMs: 2_500,
    onFinished: (job) => {
      if (job.kind === 'align' && job.preset_id === preset.id) addTest(entryFromJob(job, preset));
    },
  });

  const onionSample =
    activeSamples.find((r) => r.id === onionSampleId) ??
    activeSamples.find((r) => r.state === nowState) ??
    master;

  const shift: Shift = view === 'live' ? (liveShift ?? NO_SHIFT) : sampleShift(shownSample);
  const lastCheck = tests.find((t) => t.check)?.check ?? null;

  const value: StudioContextValue = {
    preset,
    camera,
    frame: preset.frame ?? liveSize ?? { width: 1280, height: 720 },
    hasMaster: master !== null,
    master,
    activeSamples,
    tool,
    setTool: (next) => setSearch({ tool: next }),
    view,
    shownSample,
    showView: (next, id) => {
      setSampleId(id ?? null);
      setSearch({ view: next });
    },
    tab,
    setTab: (next) => setSearch({ tab: next }),
    onion,
    setOnion,
    onionSample,
    setOnionSampleId,
    layers,
    toggleLayer: (layer) => setLayers({ ...layers, [layer]: !layers[layer] }),
    selectedId,
    setSelectedId,
    hoveredId,
    setHoveredId,
    shift,
    liveShift,
    setLiveShift,
    nowState,
    liveLighting,
    livePaused,
    setLiveSize: (size) =>
      setLiveSize((current) =>
        current && current.width === size.width && current.height === size.height ? current : size,
      ),
    tests,
    addTest,
    lastCheck,
    save,
    deadZones,
  };

  return (
    <StudioContext.Provider value={value}>
      <StudioShortcuts />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto xl:overflow-hidden">
        <StudioHeader />
        <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
          <div className="flex min-h-[min(75vh,62vw)] min-w-0 flex-1 flex-col xl:min-h-0">
            <StudioCanvas />
          </div>
          <StudioRail />
        </div>
      </div>
      <AlignSampleDialog />
    </StudioContext.Provider>
  );
}

/** V, L, D pick a tool, S saves the view, Esc leaves a tool, Delete (on the picture) removes the selected landmark. */
function StudioShortcuts() {
  const { setTool, tool, save, selectedId, setSelectedId, preset } = useStudio();
  const remove = useDeleteLandmark(preset.id);
  const group = 'Studio';
  useShortcut('v', () => setTool('select'), { description: 'Select and move landmarks', group });
  useShortcut('l', () => setTool('landmark'), { description: 'Add landmark tool', group });
  useShortcut('d', () => setTool('deadzone'), { description: 'Dead-zone brush (Alt erases)', group });
  useShortcut('s', () => void save.saveView(), {
    description: 'Save this view',
    group,
    enabled: !save.saving,
  });
  useShortcut(
    'escape',
    () => {
      if (tool !== 'select') setTool('select');
      else setSelectedId(null);
    },
    {
      description: 'Leave the tool or clear the selection',
      group,
      enabled: tool !== 'select' || selectedId !== null,
    },
  );
  useShortcut(
    'delete',
    (event) => {
      // Only from the picture (or nothing focused): Delete on a rail button or menu must not remove a box.
      const target = event.target;
      const fromCanvas =
        target === document.body || (target instanceof Element && target.closest('[data-studio-canvas]'));
      if (!selectedId || !fromCanvas) return;
      setSelectedId(null);
      remove.mutate(selectedId);
    },
    { description: 'Remove the selected landmark', group, enabled: selectedId !== null },
  );
  return null;
}

function StudioRail() {
  const { preset, tab, setTab } = useStudio();
  const suggested = preset.reference_list.filter((r) => r.status === 'suggested').length;
  return (
    <aside
      aria-label="Studio panels"
      className="flex min-h-0 w-full shrink-0 flex-col border-t bg-background xl:w-[360px] xl:border-t-0 xl:border-l 2xl:w-[380px]"
    >
      <Tabs
        value={tab}
        onValueChange={(next) => setTab(next as RailTab)}
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <TabsList className="mx-4 mt-3 grid w-auto grid-cols-3">
          <TabsTrigger value="views">
            Views
            {suggested ? (
              <span className="size-1.5 rounded-full bg-warning" aria-label={`${suggested} to review`} />
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="landmarks">
            Landmarks
            <span className="tabular text-xs text-muted-foreground">{preset.landmark_list.length}</span>
          </TabsTrigger>
          <TabsTrigger value="test">Test</TabsTrigger>
        </TabsList>
        <ScrollArea className="min-h-0 flex-1">
          <TabsContent value="views" className="mt-0">
            <ViewsPanel />
          </TabsContent>
          <TabsContent value="landmarks" className="mt-0">
            <LandmarksPanel />
          </TabsContent>
          <TabsContent value="test" className="mt-0">
            <TestPanel />
          </TabsContent>
        </ScrollArea>
      </Tabs>
    </aside>
  );
}
