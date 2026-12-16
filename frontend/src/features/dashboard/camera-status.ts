import { useQueries, type UseQueryResult } from '@tanstack/react-query';

import { alignmentQuery, jobQuery } from '@/api/queries';
import type { Alignment, AlignmentMeasured, Camera, Job } from '@/api/types';
import { plural } from '@/lib/format';
import { LIGHTING_STATES } from '@/lib/lighting';
import { cameraTone, needsAttention, type AlignmentSignal, type Tone } from '@/lib/tone';

/** At least one preset has an active saved view, so an alignment check can say something. */
export function hasSavedViews(camera: Camera): boolean {
  return (camera.presets ?? []).some((preset) => preset.references > 0);
}

/** The newer of two answers about the same camera's job (the list and the job poll can disagree briefly). */
export function latestJob(fromList: Job | null, fromPoll: Job | null | undefined): Job | null {
  if (fromPoll === undefined) return fromList;
  if (!fromList || !fromPoll) return fromPoll ?? fromList;
  if (fromList.id === fromPoll.id) return fromPoll;
  return Date.parse(fromPoll.started_at) >= Date.parse(fromList.started_at) ? fromPoll : fromList;
}

/** What the alignment query says, as cameraTone wants it. */
export function alignmentSignal(
  camera: Camera,
  query: Pick<UseQueryResult<Alignment>, 'data' | 'isError'>,
): AlignmentSignal {
  if (!camera.enabled || !hasSavedViews(camera)) return undefined;
  if (query.isError) return 'error';
  return query.data;
}

export interface FleetStatus {
  tones: Map<string, Tone>;
  counts: { all: number; attention: number; moving: number; onTarget: number };
}

/**
 * Tone of every camera for the summary and the filter tabs. Reads alignment and job answers from the cache
 * only (enabled: false); the tiles decide when to fetch them.
 */
export function useFleetStatus(cameras: readonly Camera[]): FleetStatus {
  const alignments = useQueries({
    queries: cameras.map((camera) => ({ ...alignmentQuery(camera.id), enabled: false })),
  });
  const jobs = useQueries({
    queries: cameras.map((camera) => ({ ...jobQuery(camera.id), enabled: false })),
  });
  const tones = new Map<string, Tone>();
  const counts = { all: cameras.length, attention: 0, moving: 0, onTarget: 0 };
  cameras.forEach((camera, index) => {
    const alignment = alignments[index];
    const job = latestJob(camera.job, jobs[index]?.data);
    const tone = cameraTone(camera, alignment ? alignmentSignal(camera, alignment) : undefined, job);
    tones.set(camera.id, tone);
    if (needsAttention(tone)) counts.attention += 1;
    if (tone === 'busy') counts.moving += 1;
    if (tone === 'ok' && alignment?.data?.state === 'measured') counts.onTarget += 1;
  });
  return { tones, counts };
}

export type DashboardFilter = 'all' | 'attention' | 'moving';

export function matchesFilter(tone: Tone | undefined, filter: DashboardFilter): boolean {
  if (filter === 'all' || !tone) return filter === 'all';
  return filter === 'attention' ? needsAttention(tone) : tone === 'busy';
}

export type Verdict = 'on_target' | 'off_target' | 'too_far';

/** Same thresholds as cameraTone: within tolerance, correctable from here, or beyond the safety limit. */
export function verdictOf(result: AlignmentMeasured): Verdict {
  if (result.within_tolerance) return 'on_target';
  if (result.too_far) return 'too_far';
  return 'off_target';
}

/** "4 cameras · 3 on target · 1 needs attention · 1 moving". */
export function fleetSummary({ counts }: FleetStatus): string {
  return [
    plural(counts.all, 'camera'),
    counts.onTarget ? `${counts.onTarget} on target` : '',
    counts.attention ? `${counts.attention} ${counts.attention === 1 ? 'needs' : 'need'} attention` : '',
    counts.moving ? `${counts.moving} moving` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The driver label without its note in brackets: "TP-Link Tapo (ONVIF)" becomes "TP-Link Tapo". */
export function shortDriverLabel(label: string): string {
  return label.replace(/\s*\(.*\)\s*$/, '').trim() || label;
}

/** For each lighting state, how many presets have a saved view in it. */
export function lightingCoverage(camera: Camera) {
  const presets = (camera.presets ?? []).filter((preset) => preset.references > 0);
  return LIGHTING_STATES.map((state) => ({
    state,
    covered: presets.filter((preset) => preset.lighting_states.includes(state.id)).length,
    total: presets.length,
  }));
}
