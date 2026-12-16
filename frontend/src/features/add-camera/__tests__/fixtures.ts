import type { Catalog, CatalogModel, DetectCandidate, DetectResult, Driver } from '@/api/types';

/** A trimmed copy of app/camera/catalog.json. Test data only; addresses from RFC 5737. */
const hints = (account: string, stream: string, setup: string[] = []) => ({ account, stream, setup });

function model(
  overrides: Partial<CatalogModel> & Pick<CatalogModel, 'id' | 'driver' | 'vendor' | 'model'>,
): CatalogModel {
  return {
    brand_aliases: [],
    model_aliases: [],
    status: 'tested',
    distinguish: null,
    onvif: null,
    rtsp: null,
    picture: { prefer: 'rtsp' },
    hints: hints('The camera account.', 'The RTSP URL.'),
    docs: null,
    ...overrides,
  };
}

const fp = (regex: string) => ({ regex, flags: null, verified: true });

export const catalog: Catalog = {
  version: 1,
  models: [
    model({
      id: 'tplink_tapo',
      driver: 'tplink_tapo',
      vendor: 'TP-Link',
      model: 'Tapo (TC40, C500 and similar)',
      brand_aliases: ['tapo', 'tp-link', 'tplink'],
      model_aliases: ['tc40', 'c500'],
      distinguish: 'Set up in the Tapo app; ONVIF on port 2020',
      onvif: {
        ports: [2020],
        device_service_path: '/onvif/device_service',
        auth: 'ws_security',
        close_connection: false,
        fingerprint: { manufacturer: fp('^tp-link'), model: null, hardware_id: null, firmware: null },
        lenses: 'single',
      },
      rtsp: {
        port: 554,
        direct_read: true,
        streams: [
          { id: 'main', path: '/stream1', resolution: null, recommended: true, note: null },
          { id: 'sub', path: '/stream2', resolution: null, recommended: false, note: null },
        ],
      },
      hints: hints('The camera account from the Tapo app.', 'stream1 is the main stream.', [
        'Create the camera account in the Tapo app before adding the camera.',
      ]),
    }),
    model({
      id: 'gwell_yoosee_a28b',
      driver: 'gwell_yoosee_a28b',
      vendor: 'Gwell (Yoosee)',
      model: 'A28b and single-lens Yoosee',
      brand_aliases: ['yoosee', 'gwell'],
      model_aliases: ['a28b'],
      onvif: {
        ports: [5000],
        device_service_path: '/onvif/device_service',
        auth: 'ignored',
        close_connection: true,
        fingerprint: {
          manufacturer: fp('^Technology$'),
          model: fp('^IPC$'),
          hardware_id: null,
          firmware: fp('^46'),
        },
        lenses: 'stacked_or_single',
      },
      rtsp: {
        port: 554,
        direct_read: false,
        streams: [
          { id: 'sub', path: '/onvif2', resolution: null, recommended: true, note: null },
          { id: 'main', path: '/onvif1', resolution: null, recommended: false, note: null },
        ],
      },
      picture: { prefer: 'go2rtc_frame' },
      hints: hints('The Yoosee admin account.', 'Use go2rtc frame.jpeg as the snapshot URL.'),
    }),
    model({
      id: 'gwell_yoosee_e27',
      driver: 'gwell_yoosee_e27',
      vendor: 'Gwell (Yoosee)',
      model: 'E27 bulb',
      brand_aliases: ['yoosee', 'gwell'],
      model_aliases: ['e27', 'bulb'],
      onvif: {
        ports: [5000],
        device_service_path: '/onvif/device_service',
        auth: 'ignored',
        close_connection: true,
        fingerprint: {
          manufacturer: fp('^Technology$'),
          model: fp('^IPC$'),
          hardware_id: null,
          firmware: fp('^33'),
        },
        lenses: 'single',
      },
      rtsp: {
        port: 554,
        direct_read: false,
        streams: [{ id: 'sub', path: '/onvif2', resolution: '640x360', recommended: true, note: null }],
      },
      picture: { prefer: 'go2rtc_frame' },
    }),
    model({
      id: 'xiongmai_icsee_a28b',
      driver: 'xiongmai_icsee_a28b',
      vendor: 'XiongMai (iCSee)',
      model: 'A28b (XM535, dual lens)',
      brand_aliases: ['icsee', 'xiongmai', 'xm'],
      model_aliases: ['a28b', 'xm535'],
      onvif: {
        ports: [8899],
        device_service_path: '/onvif/device_service',
        auth: 'ws_security',
        close_connection: false,
        fingerprint: { manufacturer: fp('^H264$'), model: fp('^XM535_'), hardware_id: null, firmware: null },
        lenses: 'stacked',
      },
      rtsp: {
        port: 554,
        direct_read: true,
        streams: [
          {
            id: 'main',
            path: '/cam/realmonitor?channel=0&subtype=0',
            resolution: '2304x2592',
            recommended: true,
            note: null,
          },
          {
            id: 'sub',
            path: '/cam/realmonitor?channel=0&subtype=1',
            resolution: null,
            recommended: false,
            note: null,
          },
        ],
      },
    }),
    model({
      id: 'onvif_generic',
      driver: 'tplink_tapo',
      vendor: 'Other',
      model: 'Other ONVIF camera (RelativeMove)',
      brand_aliases: ['onvif', 'generic'],
      status: 'fallback',
    }),
  ],
};

const capabilities = {
  relative_move_native: true,
  presets: 'native' as const,
  status_reliable: true,
  stop_supported: true,
  motion_latency: 1,
  nudge_fallback: 0.01,
  move_quantum: 0,
  min_offset_fraction: 0,
  min_backlash: [0, 0],
  settle_min_seconds: null,
};

function driver(
  id: string,
  vendor: string,
  label: string,
  port: number | null,
  extra: Partial<Driver> = {},
): Driver {
  return {
    id,
    vendor,
    model: label,
    label,
    default_onvif_port: port,
    needs_connection: true,
    simulated: false,
    capabilities,
    ...extra,
  } as Driver;
}

export const drivers: Driver[] = [
  driver('tplink_tapo', 'TP-Link', 'TP-Link Tapo (ONVIF)', 2020),
  driver('gwell_yoosee_a28b', 'Gwell (Yoosee)', 'Gwell / Yoosee A28b', 5000),
  driver('gwell_yoosee_e27', 'Gwell (Yoosee)', 'Gwell Yoosee E27 bulb', 5000, {
    capabilities: { ...capabilities, settle_min_seconds: 5 },
  } as Partial<Driver>),
  driver('xiongmai_icsee_a28b', 'XiongMai (iCSee)', 'XiongMai iCSee A28b (ONVIF)', 8899),
  driver('simulation', 'Built-in', 'Simulated camera', null, { needs_connection: false, simulated: true }),
];

export function candidate(
  overrides: Partial<DetectCandidate> & Pick<DetectCandidate, 'catalog_id'>,
): DetectCandidate {
  const entry = catalog.models.find((m) => m.id === overrides.catalog_id);
  return {
    driver: entry?.driver ?? 'tplink_tapo',
    label: entry ? `${entry.vendor} ${entry.model}` : overrides.catalog_id,
    confidence: 'high',
    score: 1,
    reasons: ['Model “XM535_X6E-WEQ_8M” matches', 'ONVIF answers on port 8899'],
    distinguish: entry?.distinguish ?? null,
    prefill: {
      adapter_type: entry?.driver ?? 'tplink_tapo',
      onvif_host: '192.0.2.60',
      onvif_port: entry?.onvif?.ports[0] ?? null,
      stream: null,
      streams: [],
      settle_min_seconds: null,
    },
    ...overrides,
  };
}

export const xiongmaiDetected: DetectResult = {
  host: '192.0.2.60',
  elapsed_ms: 1840,
  probes: [
    { port: 2020, result: 'closed', auth: null, ms: 3 },
    { port: 8899, result: 'onvif', auth: 'ws_security', ms: 120 },
    { port: 554, result: 'open', auth: null, ms: 2 },
  ],
  device: {
    manufacturer: 'H264',
    model: 'XM535_X6E-WEQ_8M',
    firmware: 'V5.07.X02.000A07F3',
    hardware_id: '00001',
  },
  candidates: [
    candidate({
      catalog_id: 'xiongmai_icsee_a28b',
      prefill: {
        adapter_type: 'xiongmai_icsee_a28b',
        onvif_host: '192.0.2.60',
        onvif_port: 8899,
        stream: {
          url: 'rtsp://192.0.2.60:554/cam/realmonitor?channel=0&subtype=0',
          needs_credentials: true,
          source: 'camera',
        },
        streams: [
          { id: 'main', url: 'rtsp://192.0.2.60:554/cam/realmonitor?channel=0&subtype=0' },
          { id: 'sub', url: 'rtsp://192.0.2.60:554/cam/realmonitor?channel=0&subtype=1' },
        ],
        settle_min_seconds: null,
      },
    }),
  ],
  warnings: [],
};

export const gwellAmbiguous: DetectResult = {
  host: '192.0.2.30',
  elapsed_ms: 900,
  probes: [{ port: 5000, result: 'onvif', auth: 'ignored', ms: 80 }],
  device: { manufacturer: 'Technology', model: 'IPC', firmware: null, hardware_id: 'Ver 2.1' },
  candidates: [
    candidate({
      catalog_id: 'gwell_yoosee_a28b',
      confidence: 'medium',
      score: 0.67,
      reasons: ['ONVIF answers on port 5000'],
    }),
    candidate({
      catalog_id: 'gwell_yoosee_e27',
      confidence: 'medium',
      score: 0.67,
      reasons: ['ONVIF answers on port 5000'],
    }),
  ],
  warnings: [],
};
