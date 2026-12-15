import { z } from 'zod';

import type { Camera, CameraUpdate } from '@/api/types';

/** What the settings form edits. Secrets start empty: an empty secret keeps the stored one. */
export interface SettingsValues {
  tolerance_px: number | null;
  /** max_offset_fraction shown as a percentage of the picture width. */
  max_offset_pct: number | null;
  max_iterations: number | null;
  step_gain: number | null;
  settle_min_seconds: number | null;
  settle_timeout_seconds: number | null;
  nudge_enabled: boolean;
  nudge_px: number | null;
  tap_window_ms: number | null;
  name: string;
  enabled: boolean;
  proxy_port: number | null;
  onvif_host: string;
  onvif_port: number | null;
  onvif_username: string;
  onvif_password: string;
  stream_url: string;
  snapshot_url: string;
}

export type SettingsField = keyof SettingsValues;

const round = (value: number, digits: number) => Number(value.toFixed(digits));

export function valuesFromCamera(camera: Camera): SettingsValues {
  const s = camera.settings;
  return {
    tolerance_px: s.tolerance_px,
    max_offset_pct: round(s.max_offset_fraction * 100, 2),
    max_iterations: s.max_iterations,
    step_gain: s.step_gain,
    settle_min_seconds: s.settle_min_seconds,
    settle_timeout_seconds: s.settle_timeout_seconds,
    nudge_enabled: s.nudge_enabled,
    nudge_px: s.nudge_px,
    tap_window_ms: s.tap_window_ms,
    name: camera.name,
    enabled: camera.enabled,
    proxy_port: camera.proxy_port,
    onvif_host: camera.onvif_host,
    onvif_port: camera.onvif_port,
    onvif_username: camera.onvif_username,
    onvif_password: '',
    stream_url: '',
    snapshot_url: '',
  };
}

const number = (min: number, max: number, unit = '') =>
  z.number({ error: 'Enter a number' }).min(min, `At least ${min}${unit}`).max(max, `At most ${max}${unit}`);

const integer = (min: number, max: number, unit = '') => number(min, max, unit).int('Use a whole number');

const url = (schemes: string[], what: string) =>
  z
    .string()
    .trim()
    .refine((value) => !value || schemes.some((scheme) => value.toLowerCase().startsWith(scheme)), {
      message: `${what} must start with ${schemes.join(' or ')}`,
    });

/** Mirrors CameraUpdate's limits (app/api/schemas.py). */
export function makeSettingsSchema(simulated: boolean) {
  return z.object({
    tolerance_px: number(1, 50, ' px'),
    max_offset_pct: number(2, 40, '%'),
    max_iterations: integer(1, 20),
    step_gain: number(0.2, 1),
    settle_min_seconds: number(0, 10, ' s'),
    settle_timeout_seconds: number(1, 60, ' s'),
    nudge_enabled: z.boolean(),
    nudge_px: integer(5, 400, ' px'),
    tap_window_ms: integer(80, 1000, ' ms'),
    name: z.string().trim().min(1, 'Give the camera a name').max(100, 'At most 100 characters'),
    enabled: z.boolean(),
    proxy_port: integer(1024, 65535),
    onvif_host: simulated ? z.string() : z.string().trim().min(1, 'Enter the camera address').max(255),
    onvif_port: simulated ? z.number().nullable() : integer(1, 65535),
    onvif_username: z.string().max(255),
    onvif_password: z.string().max(255),
    stream_url: url(['rtsp://', 'rtsps://'], 'The stream URL'),
    snapshot_url: url(['http://', 'https://'], 'The snapshot URL'),
  });
}

const FIELDS: Record<SettingsField, true> = {
  tolerance_px: true,
  max_offset_pct: true,
  max_iterations: true,
  step_gain: true,
  settle_min_seconds: true,
  settle_timeout_seconds: true,
  nudge_enabled: true,
  nudge_px: true,
  tap_window_ms: true,
  name: true,
  enabled: true,
  proxy_port: true,
  onvif_host: true,
  onvif_port: true,
  onvif_username: true,
  onvif_password: true,
  stream_url: true,
  snapshot_url: true,
};

/** Form field that holds a server field (max_offset_fraction is edited as a percentage). */
export function formFieldFor(serverField: string): SettingsField | null {
  if (serverField === 'max_offset_fraction') return 'max_offset_pct';
  return serverField in FIELDS ? (serverField as SettingsField) : null;
}

const SECRETS = new Set<SettingsField>(['onvif_password', 'stream_url', 'snapshot_url']);
const CONNECTION = new Set<SettingsField>([
  'onvif_host',
  'onvif_port',
  'onvif_username',
  'onvif_password',
  'stream_url',
  'snapshot_url',
]);

/** Whether a field differs from what the server has (secrets: whether something was typed). */
export function isChanged(field: SettingsField, values: SettingsValues, baseline: SettingsValues): boolean {
  const value = values[field];
  if (SECRETS.has(field)) return typeof value === 'string' && value.trim() !== '';
  if (typeof value === 'string') return value.trim() !== String(baseline[field] ?? '').trim();
  return value !== baseline[field];
}

/**
 * The PATCH body: only the fields that changed. Empty secrets are left out, so the stored password and URLs
 * stay. Simulated cameras have no connection fields.
 */
export function buildPatch(
  values: SettingsValues,
  baseline: SettingsValues,
  simulated: boolean,
): CameraUpdate {
  const patch: Record<string, unknown> = {};
  for (const field of Object.keys(values) as SettingsField[]) {
    if (simulated && CONNECTION.has(field)) continue;
    if (!isChanged(field, values, baseline)) continue;
    const value = values[field];
    if (field === 'max_offset_pct') {
      patch.max_offset_fraction = round((value as number) / 100, 4);
    } else {
      patch[field] = typeof value === 'string' ? value.trim() : value;
    }
  }
  return patch as CameraUpdate;
}
