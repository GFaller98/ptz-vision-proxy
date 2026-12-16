import { Lamp, MoonStar, Sun, type LucideIcon } from 'lucide-react';

import type { LightingState } from '@/api/types';

export interface LightingStateInfo {
  id: LightingState;
  label: string;
  /** Short name for tight spaces. */
  short: string;
  icon: LucideIcon;
  /** How to get the camera into this state, shown when it is in another one. */
  hint: string;
}

/** The three lighting states, in display order. Ids match the backend (LightingState in the OpenAPI schema). */
export const LIGHTING_STATES: readonly LightingStateInfo[] = [
  {
    id: 'day',
    label: 'Daylight',
    short: 'Day',
    icon: Sun,
    hint: 'Capture in daylight with the camera in colour mode.',
  },
  {
    id: 'night_color',
    label: 'Night (lamps)',
    short: 'Lamps',
    icon: Lamp,
    hint: 'After dark, turn the outdoor lamps on (or the camera’s white light) and set night vision to colour or off.',
  },
  {
    id: 'night_ir',
    label: 'Night (infrared)',
    short: 'Infrared',
    icon: MoonStar,
    hint: 'After dark, set night vision to infrared or auto and turn the lamps off.',
  },
];

const BY_ID = new Map(LIGHTING_STATES.map((state) => [state.id, state]));

export function lightingInfo(state: LightingState): LightingStateInfo {
  const info = BY_ID.get(state);
  if (!info) throw new Error(`Unknown lighting state ${state}`);
  return info;
}

export function isLightingState(value: unknown): value is LightingState {
  return typeof value === 'string' && BY_ID.has(value as LightingState);
}
