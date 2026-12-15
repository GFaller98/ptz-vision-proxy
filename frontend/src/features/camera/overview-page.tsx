import { useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { cameraQuery } from '@/api/queries/cameras';
import type { LightingState } from '@/api/types';
import { JobPanel } from '@/components/job/job-panel';
import { ActivityPreview } from '@/features/activity/activity-preview';
import { SimulatorCard } from '@/features/simulator/simulator-card';

import { AttentionCallouts } from './attention-callouts';
import { CalibrationCard } from './calibration-card';
import { CameraStage } from './camera-stage';
import { FrigateCard } from './frigate-card';
import { isSimulated } from './preset-status';
import { PresetsSection } from './presets-section';

/**
 * The camera at a glance: the live picture with pan and tilt, the presets with their state, and a side rail with
 * the job, calibration, Frigate connection and recent activity.
 */
export function OverviewPage({ cameraId }: { cameraId: string }) {
  const { data: camera } = useSuspenseQuery(cameraQuery(cameraId));
  const [liveLighting, setLiveLighting] = useState<LightingState | undefined>();
  const simulated = isSimulated(camera);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="grid min-w-0 content-start gap-6">
        <AttentionCallouts camera={camera} />
        <CameraStage
          camera={camera}
          onPicture={simulated ? (state) => setLiveLighting(state.picture?.lighting?.state) : undefined}
        />
        <PresetsSection camera={camera} />
      </div>
      <aside aria-label="Camera details" className="grid content-start gap-4">
        <JobPanel cameraId={cameraId} className="rounded-xl" />
        {simulated ? <SimulatorCard camera={camera} liveLighting={liveLighting} /> : null}
        <CalibrationCard camera={camera} />
        <FrigateCard camera={camera} />
        <ActivityPreview cameraId={cameraId} />
      </aside>
    </div>
  );
}
