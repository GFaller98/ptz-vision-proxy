import { createContext, useContext } from 'react';

import type { Camera, CheckResult, LightingState, LiveLighting, PresetDetail, Reference } from '@/api/types';
import type { Size } from '@/components/frame-viewer';

import type { Shift } from './studio-geometry';
import type { useDeadZones } from './use-dead-zones';
import type { SaveView } from './use-save-view';

export type Tool = 'select' | 'landmark' | 'deadzone';
export type Layer = 'landmarks' | 'deadzones' | 'clock' | 'match';
/** Canvas background: the live picture, or the saved sample of a lighting state. */
export type View = 'live' | LightingState;
export type RailTab = 'views' | 'landmarks' | 'test';

export interface TestEntry {
  id: string;
  kind: 'check' | 'align';
  at: number;
  ok: boolean;
  /** Distance from the saved spot (px), when measured. */
  distance: number | null;
  dx: number | null;
  dy: number | null;
  confidence: number | null;
  /** Label of the sample that matched. */
  reference: string | null;
  referenceState: LightingState | null;
  liveState: LightingState | null;
  message: string;
  /** Check only: the measured frame and where each landmark was found. */
  check?: CheckResult;
}

export interface StudioContextValue {
  preset: PresetDetail;
  camera: Camera | undefined;
  /** Size of the main sample, or of the live picture before there is one. */
  frame: Size;
  hasMaster: boolean;
  master: Reference | null;
  activeSamples: Reference[];

  tool: Tool;
  setTool: (tool: Tool) => void;
  view: View;
  /** The sample on the canvas when view is a lighting state. */
  shownSample: Reference | null;
  showView: (view: View, sampleId?: string) => void;
  tab: RailTab;
  setTab: (tab: RailTab) => void;

  /** Opacity (0..1) of the saved sample blended over the live picture. */
  onion: number;
  setOnion: (value: number) => void;
  onionSample: Reference | null;
  setOnionSampleId: (id: string) => void;

  layers: Record<Layer, boolean>;
  toggleLayer: (layer: Layer) => void;

  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  hoveredId: string | null;
  setHoveredId: (id: string | null) => void;

  /** Where the main sample's content is in the picture on screen (source px). */
  shift: Shift;
  /** Last measured offset of the live picture (check or capture), shown while the canvas is live. */
  liveShift: Shift | null;
  setLiveShift: (shift: Shift | null) => void;

  /** Lighting the camera sees now, after two polls agree. */
  nowState: LightingState | null;
  liveLighting: LiveLighting | null;
  /** Pause live polling (alignment dialog open). */
  livePaused: boolean;
  setLiveSize: (size: Size) => void;

  tests: TestEntry[];
  addTest: (entry: TestEntry) => void;
  /** The check whose found landmarks the "Live match" layer draws. */
  lastCheck: CheckResult | null;

  save: SaveView;
  deadZones: ReturnType<typeof useDeadZones>;
}

export const StudioContext = createContext<StudioContextValue | null>(null);

export function useStudio(): StudioContextValue {
  const value = useContext(StudioContext);
  if (!value) throw new Error('useStudio must be used inside the preset studio');
  return value;
}
