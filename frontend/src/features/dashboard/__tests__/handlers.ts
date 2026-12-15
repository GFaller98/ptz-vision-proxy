import { http, HttpResponse } from 'msw';

import type {
  AlignmentMeasured,
  AlignmentNoMatch,
  Calibration,
  CheckResult,
  Landmark,
  Preset,
  PresetDetail,
} from '@/api/types';
import { makePresetDetail } from '@/test/fixtures';

/** Test data for the dashboard and compare tests. Addresses come from the documentation ranges. */

export const calibration: Calibration = {
  mounting: 'upright',
  directions: 'upright mounting',
  pan_px_per_unit: 1400,
  tilt_px_per_unit: 1400,
  backlash_px: [1, 1],
  backlash_floor_px: [0, 0],
  min_step_px: [1, 1],
  repeatability_px: [1, 1],
  expected_precision_px: 2,
  recommended_tolerance_px: 4,
  overlay_cells: 0,
  min_command_px: [0, 0],
  motion_latency_s: 0,
  calibrated_at: '2026-12-15T09:00:00+00:00',
};

export function makePreset(overrides: Partial<Preset> = {}): Preset {
  return {
    id: 'preset1',
    camera_id: 'cam1',
    token: '1',
    name: 'Gate',
    kind: 'native',
    alignment_enabled: true,
    setup: 'ready',
    references: 1,
    suggested_references: 0,
    landmarks: 3,
    lighting_labels: ['Daylight'],
    lighting_states: ['day'],
    last_status: null,
    last_result: {},
    last_run_at: null,
    ...overrides,
  };
}

export function makeMeasured(overrides: Partial<AlignmentMeasured> = {}): AlignmentMeasured {
  return {
    state: 'measured',
    ok: true,
    reason: '',
    preset_id: 'preset1',
    preset_name: 'Gate',
    tolerance_px: 4,
    dx: 2.1,
    dy: -2.7,
    distance: 3.4,
    within_tolerance: true,
    too_far: false,
    confidence: 0.95,
    reference: 'Daylight 1',
    reference_id: 'ref1',
    reference_state: 'day',
    method: 'landmarks',
    landmarks: [],
    lighting: null,
    last_called: true,
    capture_url: '/api/captures/cap1',
    ...overrides,
  };
}

export function makeNoMatch(overrides: Partial<AlignmentNoMatch> = {}): AlignmentNoMatch {
  return {
    state: 'no_match',
    message: 'The view does not match any saved preset view',
    ok: false,
    reason: 'Too few landmarks found',
    preset_id: 'preset1',
    preset_name: 'Gate',
    tolerance_px: 4,
    dx: null,
    dy: null,
    distance: null,
    within_tolerance: null,
    too_far: null,
    confidence: null,
    reference: null,
    reference_id: null,
    reference_state: null,
    method: null,
    landmarks: [],
    lighting: null,
    capture_url: '/api/captures/cap1',
    ...overrides,
  };
}

export function makeLandmark(overrides: Partial<Landmark> = {}): Landmark {
  return {
    id: 'lm1',
    label: 'Landmark 1',
    x: 0.1,
    y: 0.1,
    w: 0.1,
    h: 0.1,
    badge: 'green',
    reason: 'Distinct corner',
    enabled: true,
    source: 'manual',
    per_reference: {},
    ...overrides,
  };
}

export function makeCheck(overrides: Partial<CheckResult> = {}): CheckResult {
  const { state: _state, last_called: _lastCalled, ...rest } = makeMeasured();
  return { ...rest, capture_url: '/api/captures/check1', ...overrides };
}

export function makeDetail(overrides: Partial<PresetDetail> = {}): PresetDetail {
  return makePresetDetail({
    reference_list: [
      {
        id: 'ref1',
        label: 'Daylight 1',
        image_url: '/api/references/ref1/image',
        is_master: true,
        status: 'active',
        offset: [0, 0],
        width: 1280,
        height: 720,
        use_count: 3,
        last_used_at: null,
        created_at: null,
        lighting: null,
        state: 'day',
        state_source: 'detected',
      },
    ],
    ...overrides,
  });
}

/** A tiny JPEG body (the test setup decodes any picture whose URL does not contain "corrupt"). */
export const jpeg = () =>
  HttpResponse.arrayBuffer(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer, {
    headers: { 'Content-Type': 'image/jpeg' },
  });

export const snapshotOk = http.get('/api/cameras/:id/snapshot', () => jpeg());
