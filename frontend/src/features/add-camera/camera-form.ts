/**
 * Pure logic of the add-camera form: model choices from the catalog and drivers, validation that mirrors the
 * server's CameraCreate, and the request bodies. No React here, so it is easy to test.
 */
import { z } from 'zod';

import type { CameraCreate, CameraTest, Catalog, CatalogModel, DetectCandidate, Driver } from '@/api/types';

/** Every value is a string while editing, so an emptied number field stays empty instead of becoming 0. */
export interface CameraFormValues {
  /** Catalog id, or a driver id for drivers without a catalog entry (the simulator). */
  model: string;
  name: string;
  onvif_host: string;
  onvif_port: string;
  onvif_username: string;
  onvif_password: string;
  stream_url: string;
  /** Put the camera account into the RTSP URL when saving (it is never shown in the field). */
  stream_with_account: boolean;
  snapshot_url: string;
  proxy_port: string;
  settle_min_seconds: string;
}

export type CameraField = keyof CameraFormValues;

export const EMPTY_FORM: CameraFormValues = {
  model: '',
  name: '',
  onvif_host: '',
  onvif_port: '',
  onvif_username: '',
  onvif_password: '',
  stream_url: '',
  stream_with_account: true,
  snapshot_url: '',
  proxy_port: '',
  settle_min_seconds: '',
};

/** What a model key stands for: the driver that runs it and, for real cameras, its catalog entry. */
export interface ModelChoice {
  key: string;
  label: string;
  driver: Driver | undefined;
  model: CatalogModel | undefined;
}

export function modelLabel(model: CatalogModel): string {
  return model.vendor === 'Other' ? model.model : `${model.vendor} ${model.model}`;
}

/** Drivers the catalog does not describe (the simulator, or a driver added without an entry). */
export function uncataloguedDrivers(catalog: Catalog | undefined, drivers: Driver[] | undefined): Driver[] {
  const used = new Set(catalog?.models.map((m) => m.driver));
  return (drivers ?? []).filter((d) => !used.has(d.id));
}

export function resolveChoice(
  key: string,
  catalog: Catalog | undefined,
  drivers: Driver[] | undefined,
): ModelChoice | undefined {
  if (!key) return undefined;
  const model = catalog?.models.find((m) => m.id === key);
  if (model) {
    return { key, label: modelLabel(model), model, driver: drivers?.find((d) => d.id === model.driver) };
  }
  const driver = drivers?.find((d) => d.id === key);
  return driver ? { key, label: driver.label, model: undefined, driver } : undefined;
}

/** The model key to preselect for a driver id, e.g. "simulation" from "Try a simulated camera". */
export function keyForDriver(driverId: string | undefined, catalog: Catalog | undefined): string {
  if (!driverId) return '';
  const entry = catalog?.models.find((m) => m.driver === driverId && m.status !== 'fallback');
  return entry?.id ?? driverId;
}

/** Whether the model needs an address, an account and a picture source (false for the simulator). */
export function needsConnection(choice: ModelChoice | undefined): boolean {
  return choice?.driver?.needs_connection ?? true;
}

export function defaultPort(choice: ModelChoice | undefined): number | null {
  return choice?.model?.onvif?.ports[0] ?? choice?.driver?.default_onvif_port ?? null;
}

/** The first proxy port from 2000 up that no camera uses. */
export function firstFreePort(used: Iterable<number>, from = 2000): number {
  const taken = new Set(used);
  let port = from;
  while (taken.has(port)) port += 1;
  return port;
}

export function hostForUrl(host: string): string {
  const trimmed = host.trim();
  return trimmed.includes(':') && !trimmed.startsWith('[') ? `[${trimmed}]` : trimmed;
}

/** The catalog's RTSP URL for a stream of this model, without credentials. */
export function catalogStreamUrl(model: CatalogModel | undefined, host: string, streamId?: string): string {
  const rtsp = model?.rtsp;
  if (!rtsp || !host.trim()) return '';
  const stream = rtsp.streams.find((s) => s.id === streamId) ?? rtsp.streams.find((s) => s.recommended);
  if (!stream) return '';
  return `rtsp://${hostForUrl(host)}:${rtsp.port}${stream.path.startsWith('/') ? '' : '/'}${stream.path}`;
}

/** go2rtc's JPEG frame URL, the lightest picture source when Frigate already restreams the camera. */
export function go2rtcFrameUrl(frigateHost: string, streamName: string): string {
  const host = frigateHost
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  if (!host || !streamName.trim()) return '';
  const withPort = /:\d+$/.test(host) || host.startsWith('[') ? host : `${host}:1984`;
  return `http://${withPort}/api/frame.jpeg?src=${encodeURIComponent(streamName.trim())}`;
}

/** Inserts user:password into an RTSP URL that has none. The server stores the URL encrypted. */
export function buildStreamUrl(url: string, username: string, password: string): string {
  const trimmed = url.trim();
  const match = /^(rtsps?:\/\/)([^/?#]*)(.*)$/i.exec(trimmed);
  if (!match || !username) return trimmed;
  const [, scheme, authority = '', rest = ''] = match;
  if (authority.includes('@')) return trimmed;
  const account = `${encodeURIComponent(username)}${password ? `:${encodeURIComponent(password)}` : ''}`;
  return `${scheme}${account}@${authority}${rest}`;
}

export function hasUserinfo(url: string): boolean {
  return /^rtsps?:\/\/[^/?#]*@/i.test(url.trim());
}

const portText = (min: number, message: string) =>
  z
    .string()
    .trim()
    .refine((v) => v === '' || (/^\d+$/.test(v) && Number(v) >= min && Number(v) <= 65535), message);

/**
 * Mirrors CameraCreate in app/api/schemas.py. `choiceOf` tells which fields the chosen model needs; the
 * simulator needs none of the connection fields.
 */
export function makeCameraSchema(choiceOf: (key: string) => ModelChoice | undefined) {
  return z
    .object({
      model: z.string().min(1, 'Pick the camera model'),
      name: z.string().trim().min(1, 'Give the camera a name').max(100, 'Use at most 100 characters'),
      onvif_host: z.string().trim().max(255, 'Use at most 255 characters'),
      onvif_port: portText(1, 'Use a port between 1 and 65535'),
      onvif_username: z.string().max(255),
      onvif_password: z.string().max(255),
      stream_url: z
        .string()
        .trim()
        .refine((v) => v === '' || /^rtsps?:\/\//i.test(v), 'The stream URL starts with rtsp:// or rtsps://'),
      stream_with_account: z.boolean(),
      snapshot_url: z
        .string()
        .trim()
        .refine(
          (v) => v === '' || /^https?:\/\//i.test(v),
          'The snapshot URL starts with http:// or https://',
        ),
      proxy_port: z
        .string()
        .trim()
        .min(1, 'Choose a proxy port')
        .refine(
          (v) => /^\d+$/.test(v) && Number(v) >= 1024 && Number(v) <= 65535,
          'Use a port between 1024 and 65535',
        ),
      settle_min_seconds: z
        .string()
        .trim()
        .refine((v) => v === '' || (!Number.isNaN(Number(v)) && Number(v) >= 0 && Number(v) <= 10), {
          message: 'Use a number of seconds between 0 and 10',
        }),
    })
    .superRefine((values, ctx) => {
      const choice = choiceOf(values.model);
      if (!values.model || !needsConnection(choice)) return;
      const required: [CameraField, string][] = [
        ['onvif_host', 'Enter the camera address'],
        ['onvif_username', 'Enter the camera account'],
        ['onvif_password', 'Enter the password'],
      ];
      for (const [path, message] of required) {
        if (!String(values[path]).trim()) ctx.addIssue({ code: 'custom', path: [path], message });
      }
      if (!values.stream_url.trim() && !values.snapshot_url.trim()) {
        ctx.addIssue({
          code: 'custom',
          path: ['stream_url'],
          message: 'Give a stream URL or a snapshot URL so the app can see the camera',
        });
      }
    });
}

function optionalNumber(value: string): number | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : Number(trimmed);
}

function connectionBody(
  values: CameraFormValues,
  choice: ModelChoice | undefined,
): Omit<CameraTest, 'preview'> {
  const adapter = choice?.model?.driver ?? choice?.driver?.id ?? values.model;
  if (!needsConnection(choice)) {
    return {
      adapter_type: adapter,
      onvif_host: '',
      onvif_port: null,
      onvif_username: '',
      onvif_password: '',
      stream_url: '',
      snapshot_url: '',
    };
  }
  const stream = values.stream_url.trim();
  return {
    adapter_type: adapter,
    onvif_host: values.onvif_host.trim(),
    onvif_port: optionalNumber(values.onvif_port),
    onvif_username: values.onvif_username.trim(),
    onvif_password: values.onvif_password,
    stream_url:
      stream && values.stream_with_account
        ? buildStreamUrl(stream, values.onvif_username.trim(), values.onvif_password)
        : stream,
    snapshot_url: values.snapshot_url.trim(),
  };
}

export function toCameraTest(values: CameraFormValues, choice: ModelChoice | undefined): CameraTest {
  return { ...connectionBody(values, choice), preview: true };
}

export function toCameraCreate(values: CameraFormValues, choice: ModelChoice | undefined): CameraCreate {
  return {
    ...connectionBody(values, choice),
    name: values.name.trim(),
    proxy_port: Number(values.proxy_port.trim()),
    settle_min_seconds: optionalNumber(values.settle_min_seconds),
  };
}

/** A key that changes whenever a field the connection test depends on changes. */
export function connectionKey(values: CameraFormValues): string {
  return JSON.stringify([
    values.model,
    values.onvif_host.trim(),
    values.onvif_port.trim(),
    values.onvif_username.trim(),
    values.onvif_password,
    values.stream_url.trim(),
    values.stream_with_account,
    values.snapshot_url.trim(),
  ]);
}

/** Maps a FastAPI 422 `loc` to a form field. adapter_type is the model picker. */
export function fieldForLoc(loc: (string | number)[] | undefined): CameraField | undefined {
  const name = loc?.filter((part) => part !== 'body')[0];
  if (name === 'adapter_type') return 'model';
  if (typeof name === 'string' && name in EMPTY_FORM) return name as CameraField;
  return undefined;
}

export const CONFIDENCE_LABEL: Record<DetectCandidate['confidence'], string> = {
  high: 'Strong match',
  medium: 'Likely match',
  low: 'Weak match',
};

/** Whether the app can read the model's RTSP itself. Gwell cannot: it needs go2rtc. */
export function readsRtspDirectly(choice: ModelChoice | undefined): boolean {
  return choice?.model?.rtsp?.direct_read ?? true;
}

/** Stream ids the picker offers for a model (detected streams win over the catalog's). */
export function streamOptions(
  choice: ModelChoice | undefined,
  candidate: DetectCandidate | undefined,
): { id: string; label: string; url?: string }[] {
  const catalogStreams = choice?.model?.rtsp?.streams ?? [];
  const label = (id: string) => {
    const stream = catalogStreams.find((s) => s.id === id);
    const name = id === 'main' ? 'Main' : id === 'sub' ? 'Sub' : id;
    return stream?.resolution ? `${name} · ${stream.resolution}` : name;
  };
  if (candidate && candidate.catalog_id === choice?.key && candidate.prefill.streams.length > 0) {
    return candidate.prefill.streams.map((s) => ({ id: s.id, label: label(s.id), url: s.url }));
  }
  return catalogStreams.map((s) => ({ id: s.id, label: label(s.id) }));
}

export function recommendedStreamId(choice: ModelChoice | undefined): string | undefined {
  return choice?.model?.rtsp?.streams.find((s) => s.recommended)?.id;
}

/**
 * The stream URL the form fills in for a model: the camera's own URL when detection read it, else the catalog
 * path on the typed host. Empty for the simulator and for cameras the app cannot read over RTSP.
 */
export function defaultStreamUrl(
  choice: ModelChoice | undefined,
  candidate: DetectCandidate | undefined,
  host: string,
  streamId?: string,
): string {
  if (!choice || !needsConnection(choice) || !readsRtspDirectly(choice)) return '';
  const id = streamId ?? recommendedStreamId(choice);
  if (candidate && candidate.catalog_id === choice.key) {
    const detected = candidate.prefill.streams.find((s) => s.id === id)?.url ?? candidate.prefill.stream?.url;
    if (detected) return detected;
  }
  return catalogStreamUrl(choice.model, host, id);
}

/** Form values and UI state for a dialog opened with a preselected driver (or none). */
export function initialForm(
  defaultDriver: string | undefined,
  catalog: Catalog | undefined,
  drivers: Driver[] | undefined,
): { values: CameraFormValues; streamId: string | undefined; go2rtcOpen: boolean; showAccount: boolean } {
  const key = keyForDriver(defaultDriver, catalog);
  const choice = resolveChoice(key, catalog, drivers);
  if (!choice) return { values: EMPTY_FORM, streamId: undefined, go2rtcOpen: false, showAccount: false };
  const port = defaultPort(choice);
  return {
    values: { ...EMPTY_FORM, model: key, onvif_port: port != null ? String(port) : '' },
    streamId: recommendedStreamId(choice),
    go2rtcOpen: choice.model?.picture.prefer === 'go2rtc_frame',
    showAccount: needsConnection(choice),
  };
}
