import { notifyManager, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useSyncExternalStore } from 'react';
import { Cable, CircleCheck, CircleDashed, Crosshair, Loader2, Plug, PlugZap, WifiOff } from 'lucide-react';

import { qk } from '@/api/keys';
import type { Camera } from '@/api/types';
import { JOB_LABEL } from '@/components/job/job-events';
import { ago } from '@/lib/format';
import { useNow } from '@/lib/use-now';

import { StatusChip } from './status-chip';
import { useCameraJob } from './use-camera-job';

/** Width of the camera page's live picture; the header reads its cache to tell whether the camera answers. */
export const STAGE_WIDTH = 1280;

/**
 * Online / Offline from the camera page's live picture. Reads the picture query from the cache without fetching
 * (the stage polls it), so the header adds no requests.
 */
function usePictureState(cameraId: string) {
  const queryClient = useQueryClient();
  const key = qk.snapshot(cameraId, STAGE_WIDTH);
  const read = () => queryClient.getQueryCache().find({ queryKey: key, exact: true })?.state;
  // A primitive snapshot keeps useSyncExternalStore stable; the details are read from the cache after.
  useSyncExternalStore(
    (listener) => queryClient.getQueryCache().subscribe(notifyManager.batchCalls(listener)),
    () => {
      const state = read();
      return state
        ? `${state.status}:${state.fetchStatus}:${state.dataUpdatedAt}:${state.errorUpdatedAt}`
        : '';
    },
  );
  const state = read();
  return {
    status: state?.status ?? 'pending',
    error: (state?.error as Error | null | undefined) ?? null,
    dataUpdatedAt: state?.dataUpdatedAt ?? 0,
    isFetching: state?.fetchStatus === 'fetching',
  };
}

function PictureChip({ camera }: { camera: Camera }) {
  const { status, error, dataUpdatedAt, isFetching } = usePictureState(camera.id);
  const now = useNow(10_000);
  if (!camera.enabled) return null;
  if (status === 'pending') {
    return isFetching ? (
      <StatusChip tone="muted" icon={Loader2} spin>
        Connecting
      </StatusChip>
    ) : null;
  }
  const control =
    camera.presets_mode === 'virtual'
      ? Object.keys(camera.capabilities).length > 0
        ? 'Camera control answered.'
        : 'Camera control not checked yet.'
      : camera.presets_total > 0
        ? `Camera control answered: ${camera.presets_total} presets on the camera.`
        : 'No presets loaded from the camera yet.';
  if (status === 'error') {
    return (
      <StatusChip
        tone="bad"
        icon={WifiOff}
        tooltip={
          <>
            <p>No picture: {error?.message}</p>
            {dataUpdatedAt ? <p className="opacity-80">Last picture {ago(dataUpdatedAt, now)}.</p> : null}
          </>
        }
      >
        Offline
      </StatusChip>
    );
  }
  return (
    <StatusChip tone="ok" icon={Plug} tooltip={`Picture ${ago(dataUpdatedAt, now)}. ${control}`}>
      Online
    </StatusChip>
  );
}

function CalibrationChip({ camera }: { camera: Camera }) {
  const calibration = camera.calibration;
  if (!calibration) {
    return (
      <StatusChip
        tone="warn"
        icon={CircleDashed}
        tooltip="The camera has not learned how its motors move the picture, so it cannot correct itself yet."
      >
        Not calibrated
      </StatusChip>
    );
  }
  return (
    <StatusChip
      tone="ok"
      icon={CircleCheck}
      tooltip={`Precision about ±${calibration.expected_precision_px} px. Calibrated ${ago(calibration.calibrated_at)}.`}
    >
      Calibrated
    </StatusChip>
  );
}

function FrigateChip({ camera }: { camera: Camera }) {
  if (!camera.enabled) return null;
  if (camera.proxy_running) {
    return (
      <StatusChip
        tone="muted"
        icon={Cable}
        tooltip={`Frigate connects to this server on port ${camera.proxy_port}. Calls are passed through to the camera.`}
      >
        Frigate port {camera.proxy_port}
      </StatusChip>
    );
  }
  return (
    <StatusChip
      tone="bad"
      icon={PlugZap}
      tooltip={`Port ${camera.proxy_port} could not be opened. Choose another one in Settings.`}
    >
      Frigate port {camera.proxy_port} closed
    </StatusChip>
  );
}

function JobChip({ cameraId }: { cameraId: string }) {
  const { job, running } = useCameraJob(cameraId);
  if (!running || !job) return null;
  return (
    <Link
      to="/cameras/$cameraId"
      params={{ cameraId }}
      className="rounded-md focus-visible:ring-2 focus-visible:ring-ring"
    >
      <StatusChip tone="info" icon={Crosshair} className="animate-pulse">
        {JOB_LABEL[job.kind].running} <span className="tabular">{Math.round(job.progress * 100)}%</span>
      </StatusChip>
    </Link>
  );
}

/** Status at a glance, under the camera name. */
export function CameraStatusChips({ camera }: { camera: Camera }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Camera status">
      {!camera.enabled ? (
        <StatusChip tone="muted" tooltip="Switched off in this app. Its Frigate proxy is stopped.">
          Disabled
        </StatusChip>
      ) : null}
      <JobChip cameraId={camera.id} />
      <PictureChip camera={camera} />
      <CalibrationChip camera={camera} />
      <FrigateChip camera={camera} />
    </div>
  );
}
