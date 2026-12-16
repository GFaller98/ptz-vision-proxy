import type { Camera, Job, PresetDetail, Session } from '@/api/types';

/** Test data only. Addresses come from the documentation range (RFC 5737). */
export const signedIn: Session = { signed_in: true, username: 'admin' };
export const signedOut: Session = { signed_in: false, username: null };

export const health = { status: 'ok', version: 'dev', app_version: '2.0.0' };

export function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job1',
    camera_id: 'cam1',
    kind: 'calibrate',
    preset_id: null,
    state: 'running',
    progress: 0.42,
    message: 'Measuring pan',
    log: [{ t: '2026-12-15T10:00:00+00:00', text: 'Starting…', level: 'info' }],
    result: null,
    started_at: '2026-12-15T10:00:00+00:00',
    finished_at: null,
    ...overrides,
  };
}

export function makeCamera(overrides: Partial<Camera> = {}): Camera {
  return {
    id: 'cam1',
    name: 'Front gate',
    enabled: true,
    adapter_type: 'simulation',
    driver: 'simulation',
    driver_label: 'Simulated camera',
    presets_mode: 'native',
    onvif_host: '192.0.2.10',
    onvif_port: 2020,
    onvif_username: 'admin',
    stream_url: '',
    snapshot_url: '',
    live_preview: false,
    proxy_port: 2001,
    proxy_running: true,
    capabilities: {},
    calibration: null,
    settings: {
      tolerance_px: 4,
      max_iterations: 8,
      max_offset_fraction: 0.15,
      step_gain: 0.75,
      settle_min_seconds: 0.8,
      settle_timeout_seconds: 10,
      nudge_enabled: false,
      nudge_px: 40,
      tap_window_ms: 250,
    },
    job: null,
    presets_total: 3,
    presets_ready: 1,
    presets: [],
    ...overrides,
  };
}

export function makePresetDetail(overrides: Partial<PresetDetail> = {}): PresetDetail {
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
    last_status: 'never_run',
    last_result: {},
    last_run_at: null,
    lighting_states: ['day'],
    ignore_cells: [],
    overlay_cells: [],
    frame: { width: 1280, height: 720 },
    reference_list: [],
    landmark_list: [],
    camera: { id: 'cam1', name: 'Front gate', calibrated: true, tolerance_px: 4, live_preview: false },
    lighting_slots: [],
    ...overrides,
  };
}
