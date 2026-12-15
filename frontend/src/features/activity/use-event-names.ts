import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { camerasQuery } from '@/api/queries/cameras';

import type { EventNames } from './event-row';

/** Camera and preset names for activity rows, from the camera list the shell already keeps. */
export function useEventNames(): EventNames {
  const { data: cameras } = useQuery(camerasQuery());
  return useMemo(() => {
    const cameraNames = new Map<string, string>();
    const presetNames = new Map<string, string>();
    for (const camera of cameras ?? []) {
      cameraNames.set(camera.id, camera.name);
      for (const preset of camera.presets ?? []) presetNames.set(preset.id, preset.name);
    }
    return { camera: (id) => cameraNames.get(id), preset: (id) => presetNames.get(id) };
  }, [cameras]);
}
