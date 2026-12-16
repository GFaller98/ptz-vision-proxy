/**
 * Short names for the generated API types (src/api/schema.d.ts, from frontend/openapi.json).
 * Regenerate with `python scripts/export-openapi.py && pnpm --dir frontend gen:api`; never edit schema.d.ts.
 */
import type { components } from './schema';

type Schemas = components['schemas'];

export type Session = Schemas['SessionOut'];
export type Health = Schemas['HealthOut'];
export type UiSettings = Schemas['SettingsOut'];
export type Driver = Schemas['DriverOut'];
export type DriverCapabilities = Schemas['DriverCapabilitiesOut'];

export type Camera = Schemas['CameraOut'];
export type CameraSettings = Schemas['CameraSettingsOut'];
export type Calibration = Schemas['CalibrationOut'];
export type CameraCreateResult = Schemas['CameraCreateOut'];
export type CameraUpdateResult = Schemas['CameraUpdateOut'];
export type DiscoverResult = Schemas['DiscoverOut'];
export type TestConnectionResult = Schemas['TestConnectionOut'];
export type NudgeResult = Schemas['NudgeOut'];
export type SimulateResult = Schemas['SimulateOut'];
export type FrigateConfig = Schemas['FrigateConfigOut'];

export type Job = Schemas['JobOut'];
export type JobLogEntry = Schemas['JobLogEntry'];
export type JobKind = Job['kind'];
export type JobState = Job['state'];

export type Preset = Schemas['PresetOut'];
export type PresetDetail = Schemas['PresetDetailOut'];
export type Reference = Schemas['ReferenceOut'];
export type Landmark = Schemas['LandmarkOut'];
export type LightingSlot = Schemas['LightingSlotOut'];
export type SlotStats = Schemas['SlotStatsOut'];
export type Lighting = Schemas['LightingOut'];
export type LightingState = NonNullable<Lighting['state']>;

export type Measure = Schemas['CheckOut'];
export type CheckResult = Schemas['CheckOut'];
export type MeasuredLandmark = Schemas['MeasuredLandmarkOut'];
export type AlignmentMeasured = Schemas['AlignmentMeasuredOut'];
export type AlignmentNoMatch = Schemas['AlignmentNoMatchOut'];
export type AlignmentNotSetUp = Schemas['AlignmentNotSetUpOut'];
export type AlignmentBusy = Schemas['AlignmentBusyOut'];
export type Alignment = AlignmentMeasured | AlignmentNoMatch | AlignmentNotSetUp | AlignmentBusy;
export type Capture = Schemas['CaptureOut'];
export type Estimate = Schemas['EstimateOut'];

export type ActivityEvent = Schemas['EventOut'];
export type EventLevel = ActivityEvent['level'];

export type Catalog = Schemas['CatalogOut'];
export type CatalogModel = Schemas['CatalogModelOut'];
export type DetectResult = Schemas['DetectOut'];
export type DetectCandidate = Schemas['DetectCandidateOut'];

export type CameraCreate = Schemas['CameraCreate'];
export type CameraUpdate = Schemas['CameraUpdate'];
export type CameraTest = Schemas['CameraTestIn'];
export type DetectRequest = Schemas['DetectIn'];
export type ReferenceSave = Schemas['ReferenceSave'];
export type ReferencePatch = Schemas['ReferencePatch'];
export type LandmarkPatch = Schemas['LandmarkPatch'];
export type PresetPatch = Schemas['PresetPatch'];

/** Lighting reported with a live snapshot (X-Lighting-* headers), when the server sends them. */
export interface LiveLighting {
  state: LightingState;
  brightness: number | null;
  saturation: number | null;
  borderline: boolean;
}
