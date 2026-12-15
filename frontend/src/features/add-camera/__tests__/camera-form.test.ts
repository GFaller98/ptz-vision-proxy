import { describe, expect, it } from 'vitest';

import {
  buildStreamUrl,
  defaultStreamUrl,
  EMPTY_FORM,
  fieldForLoc,
  firstFreePort,
  go2rtcFrameUrl,
  initialForm,
  makeCameraSchema,
  resolveChoice,
  toCameraCreate,
} from '../camera-form';
import { buildModelOptions } from '../model-options';
import { candidate, catalog, drivers } from './fixtures';

const choiceOf = (key: string) => resolveChoice(key, catalog, drivers);

describe('camera form logic', () => {
  it('puts the account into RTSP URLs, encoded, and leaves other URLs alone', () => {
    expect(buildStreamUrl('rtsp://192.0.2.1:554/stream1', 'ad min', 'p@ss:w/rd')).toBe(
      'rtsp://ad%20min:p%40ss%3Aw%2Frd@192.0.2.1:554/stream1',
    );
    expect(buildStreamUrl('rtsp://u:p@192.0.2.1/x', 'admin', 'PASSWORD')).toBe('rtsp://u:p@192.0.2.1/x');
    expect(buildStreamUrl('rtsp://192.0.2.1/x', '', 'PASSWORD')).toBe('rtsp://192.0.2.1/x');
    expect(buildStreamUrl('http://192.0.2.1/x', 'admin', 'PASSWORD')).toBe('http://192.0.2.1/x');
  });

  it('builds the go2rtc frame URL', () => {
    expect(go2rtcFrameUrl('192.0.2.20', 'garden cam')).toBe(
      'http://192.0.2.20:1984/api/frame.jpeg?src=garden%20cam',
    );
    expect(go2rtcFrameUrl('http://192.0.2.20:1985/', 'x')).toBe(
      'http://192.0.2.20:1985/api/frame.jpeg?src=x',
    );
    expect(go2rtcFrameUrl('', 'x')).toBe('');
  });

  it('finds the first free proxy port from 2000', () => {
    expect(firstFreePort([])).toBe(2000);
    expect(firstFreePort([2000, 2001, 2003])).toBe(2002);
  });

  it('prefers the stream the camera reported over the catalog path', () => {
    const icsee = choiceOf('xiongmai_icsee_a28b');
    expect(defaultStreamUrl(icsee, undefined, '192.0.2.5')).toBe(
      'rtsp://192.0.2.5:554/cam/realmonitor?channel=0&subtype=0',
    );
    expect(defaultStreamUrl(icsee, undefined, '192.0.2.5', 'sub')).toBe(
      'rtsp://192.0.2.5:554/cam/realmonitor?channel=0&subtype=1',
    );
    const detected = candidate({
      catalog_id: 'xiongmai_icsee_a28b',
      prefill: {
        ...candidate({ catalog_id: 'xiongmai_icsee_a28b' }).prefill,
        streams: [{ id: 'main', url: 'rtsp://192.0.2.5:10554/live' }],
      },
    });
    expect(defaultStreamUrl(icsee, detected, '192.0.2.5')).toBe('rtsp://192.0.2.5:10554/live');
    expect(defaultStreamUrl(choiceOf('gwell_yoosee_e27'), undefined, '192.0.2.5')).toBe('');
    expect(defaultStreamUrl(choiceOf('simulation'), undefined, '192.0.2.5')).toBe('');
    expect(defaultStreamUrl(choiceOf('tplink_tapo'), undefined, '')).toBe('');
    expect(defaultStreamUrl(choiceOf('tplink_tapo'), undefined, 'fd00::5')).toBe(
      'rtsp://[fd00::5]:554/stream1',
    );
  });

  it('requires the connection fields only for real cameras', () => {
    const schema = makeCameraSchema(choiceOf);
    const simulated = schema.safeParse({
      ...EMPTY_FORM,
      model: 'simulation',
      name: 'Demo',
      proxy_port: '2000',
    });
    expect(simulated.success).toBe(true);
    const tapo = schema.safeParse({ ...EMPTY_FORM, model: 'tplink_tapo', name: 'Demo', proxy_port: '80' });
    expect(tapo.success).toBe(false);
    const paths = tapo.error?.issues.map((i) => i.path.join('.'));
    expect(paths).toEqual(
      expect.arrayContaining(['onvif_host', 'onvif_username', 'onvif_password', 'stream_url', 'proxy_port']),
    );
  });

  it('builds the simulator body without connection values', () => {
    const body = toCameraCreate(
      { ...EMPTY_FORM, model: 'simulation', name: ' Demo ', proxy_port: '2004', onvif_host: '192.0.2.1' },
      choiceOf('simulation'),
    );
    expect(body).toMatchObject({
      adapter_type: 'simulation',
      name: 'Demo',
      proxy_port: 2004,
      onvif_host: '',
    });
  });

  it('maps server field errors onto form fields', () => {
    expect(fieldForLoc(['body', 'adapter_type'])).toBe('model');
    expect(fieldForLoc(['body', 'proxy_port'])).toBe('proxy_port');
    expect(fieldForLoc(['body'])).toBeUndefined();
  });

  it('starts from the requested driver', () => {
    expect(initialForm('simulation', catalog, drivers).values.model).toBe('simulation');
    const gwell = initialForm('gwell_yoosee_a28b', catalog, drivers);
    expect(gwell.values).toMatchObject({ model: 'gwell_yoosee_a28b', onvif_port: '5000' });
    expect(gwell.go2rtcOpen).toBe(true);
    expect(initialForm(undefined, catalog, drivers).values.model).toBe('');
  });

  it('orders the picker: detected, vendors, built-in, other', () => {
    const options = buildModelOptions({
      catalog,
      drivers,
      candidates: [candidate({ catalog_id: 'gwell_yoosee_e27' })],
      simulationEnabled: true,
    });
    const groups = [...new Set(options.map((o) => o.group))];
    expect(groups).toEqual([
      'Detected',
      'TP-Link',
      'Gwell (Yoosee)',
      'XiongMai (iCSee)',
      'Built-in',
      'Other',
    ]);
    expect(options.filter((o) => o.value === 'gwell_yoosee_e27')).toHaveLength(1);
    const hidden = buildModelOptions({ catalog, drivers, simulationEnabled: false });
    expect(hidden.some((o) => o.value === 'simulation')).toBe(false);
  });
});
