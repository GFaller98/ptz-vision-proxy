import { describe, expect, it } from 'vitest';

import { makeCamera, makeJob } from '@/test/fixtures';

import { fleetSummary, latestJob, matchesFilter, shortDriverLabel } from '../camera-status';
import {
  effectiveRefresh,
  needsSnapshotUrlHint,
  pictureInterval,
  showsLiveVideo,
  staggerDelay,
} from '../picture-refresh';

const simulated = makeCamera();
const rtspOnly = makeCamera({
  driver: 'tplink_tapo',
  snapshot_url: '',
  stream_url: 'rtsp://admin:***@192.0.2.10/stream1',
});
const withSnapshot = makeCamera({
  driver: 'tplink_tapo',
  snapshot_url: 'http://192.0.2.20:1984/api/frame.jpeg?src=cam',
});

describe('pictureInterval', () => {
  it('picks 5 s for snapshot URLs and the simulator, 10 s for RTSP-only cameras', () => {
    expect(pictureInterval(simulated, 'auto', false)).toBe(5_000);
    expect(pictureInterval(withSnapshot, 'auto', false)).toBe(5_000);
    expect(pictureInterval(rtspOnly, 'auto', false)).toBe(10_000);
  });

  it('follows the user choice, speeds up while moving and stops when paused', () => {
    expect(pictureInterval(rtspOnly, '30s', false)).toBe(30_000);
    expect(pictureInterval(rtspOnly, '30s', true)).toBe(3_000);
    expect(pictureInterval(simulated, 'paused', true)).toBe(false);
  });

  it('suggests a snapshot URL only for RTSP-only cameras', () => {
    expect(needsSnapshotUrlHint(rtspOnly)).toBe(true);
    expect(needsSnapshotUrlHint(withSnapshot)).toBe(false);
    expect(needsSnapshotUrlHint(simulated)).toBe(false);
  });
});

describe('staggerDelay', () => {
  it('spreads first requests over the interval, at most 600 ms apart', () => {
    expect(staggerDelay(0, 5_000, 4)).toBe(0);
    expect(staggerDelay(1, 5_000, 4)).toBe(600);
    expect(staggerDelay(3, 5_000, 4)).toBe(1_800);
    expect(staggerDelay(2, 5_000, 20)).toBe(500);
    expect(staggerDelay(2, false, 3)).toBe(1_200);
  });
});

describe('camera status helpers', () => {
  it('prefers the newer job between the list and the job poll', () => {
    const old = makeJob({ id: 'j1', state: 'done', started_at: '2026-12-15T09:00:00+00:00' });
    const fresh = makeJob({ id: 'j2', state: 'running', started_at: '2026-12-15T10:00:00+00:00' });
    expect(latestJob(fresh, old)).toBe(fresh);
    expect(latestJob(old, fresh)).toBe(fresh);
    expect(latestJob(makeJob({ id: 'j1' }), old)).toBe(old);
    expect(latestJob(fresh, undefined)).toBe(fresh);
  });

  it('matches filters', () => {
    expect(matchesFilter('ok', 'all')).toBe(true);
    expect(matchesFilter('warn', 'attention')).toBe(true);
    expect(matchesFilter('bad', 'attention')).toBe(true);
    expect(matchesFilter('busy', 'attention')).toBe(false);
    expect(matchesFilter('busy', 'moving')).toBe(true);
    expect(matchesFilter(undefined, 'moving')).toBe(false);
  });

  it('writes the fleet summary', () => {
    const tones = new Map();
    expect(fleetSummary({ tones, counts: { all: 4, onTarget: 3, attention: 1, moving: 0 } })).toBe(
      '4 cameras · 3 on target · 1 needs attention',
    );
    expect(fleetSummary({ tones, counts: { all: 1, onTarget: 0, attention: 0, moving: 1 } })).toBe(
      '1 camera · 1 moving',
    );
  });

  it('shortens driver labels', () => {
    expect(shortDriverLabel('TP-Link Tapo (ONVIF)')).toBe('TP-Link Tapo');
    expect(shortDriverLabel('Simulated camera')).toBe('Simulated camera');
  });
});

describe('live video', () => {
  const go2rtc = makeCamera({ ...withSnapshot, live_preview: true });

  it('plays only for cameras with go2rtc, and only when "live" is chosen', () => {
    expect(showsLiveVideo(go2rtc, 'live')).toBe(true);
    expect(showsLiveVideo(go2rtc, 'auto')).toBe(false);
    expect(showsLiveVideo(withSnapshot, 'live')).toBe(false);
    expect(showsLiveVideo({ ...go2rtc, enabled: false }, 'live')).toBe(false);
  });

  it('polls like "auto" underneath, and falls back to "auto" when nothing can play live', () => {
    expect(pictureInterval(go2rtc, 'live', false)).toBe(5_000);
    expect(pictureInterval(rtspOnly, 'live', false)).toBe(10_000);
    expect(effectiveRefresh('live', false)).toBe('auto');
    expect(effectiveRefresh('live', true)).toBe('live');
    expect(effectiveRefresh('10s', false)).toBe('10s');
  });
});
