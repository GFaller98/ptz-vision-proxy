import { describe, expect, it } from 'vitest';

import type { AlignmentMeasured } from '@/api/types';
import { makeCamera, makeJob } from '@/test/fixtures';

import { cameraTone } from './tone';

const calibrated = makeCamera({
  calibration: {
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
    calibrated_at: null,
  },
});

function measured(distance: number, overrides: Partial<AlignmentMeasured> = {}): AlignmentMeasured {
  return {
    state: 'measured',
    ok: true,
    reason: '',
    tolerance_px: 4,
    preset_id: 'p1',
    preset_name: 'Gate',
    dx: distance,
    dy: 0,
    distance,
    within_tolerance: distance <= 4,
    too_far: false,
    confidence: 0.9,
    reference: 'Daylight',
    method: 'landmarks',
    landmarks: [],
    lighting: null,
    reference_id: null,
    reference_state: null,
    capture_url: '/api/captures/x',
    last_called: true,
    ...overrides,
  };
}

describe('cameraTone', () => {
  it.each([
    ['disabled wins over everything', makeCamera({ enabled: false, job: makeJob() }), undefined, 'disabled'],
    ['a running job is busy', makeCamera({ job: makeJob() }), undefined, 'busy'],
    [
      'a stopped proxy is bad',
      makeCamera({ proxy_running: false, calibration: calibrated.calibration }),
      undefined,
      'bad',
    ],
    ['too far is bad', calibrated, measured(9, { too_far: true }), 'bad'],
    ['more than 3x tolerance is bad', calibrated, measured(13), 'bad'],
    ['no match is bad', calibrated, { state: 'no_match', message: 'x' } as never, 'bad'],
    ['a failed check is bad', calibrated, 'error', 'bad'],
    ['off target is a warning', calibrated, measured(6), 'warn'],
    ['not calibrated is a warning', makeCamera(), undefined, 'warn'],
    ['no preset ready is a warning', makeCamera({ ...calibrated, presets_ready: 0 }), undefined, 'warn'],
    ['on target is ok', calibrated, measured(2), 'ok'],
    ['nothing to report is ok', calibrated, undefined, 'ok'],
    [
      'no presets yet is unknown',
      makeCamera({ ...calibrated, presets_total: 0, presets_ready: 0 }),
      undefined,
      'unknown',
    ],
  ] as const)('%s', (_name, camera, alignment, tone) => {
    expect(cameraTone(camera, alignment)).toBe(tone);
  });
});
