import { Link } from '@tanstack/react-router';
import { CircleAlert, Loader2, PowerOff, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

import type { Camera } from '@/api/types';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { useSetEnabled } from './use-camera-actions';

function Callout({
  tone,
  icon: Icon,
  children,
  action,
}: {
  tone: 'warn' | 'bad' | 'muted';
  icon: typeof CircleAlert;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-3 py-2 text-sm',
        tone === 'warn' && 'bg-warning-bg text-warning-ink',
        tone === 'bad' && 'bg-danger-bg text-danger-ink',
        tone === 'muted' && 'bg-muted text-muted-foreground',
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">{children}</p>
      {action}
    </div>
  );
}

/**
 * Only what needs the user's attention, one line each. Nothing here blocks the page: the picture, presets and
 * controls stay usable.
 */
export function AttentionCallouts({ camera }: { camera: Camera }) {
  const setEnabled = useSetEnabled(camera.id);
  const items: ReactNode[] = [];

  if (!camera.enabled) {
    items.push(
      <Callout
        key="disabled"
        tone="muted"
        icon={PowerOff}
        action={
          <Button
            size="xs"
            variant="outline"
            onClick={() => setEnabled.mutate(true)}
            disabled={setEnabled.isPending}
          >
            {setEnabled.isPending ? <Loader2 className="animate-spin" /> : null}
            Enable
          </Button>
        }
      >
        This camera is disabled. Its Frigate proxy is stopped and nothing is corrected.
      </Callout>,
    );
  } else if (!camera.proxy_running) {
    items.push(
      <Callout
        key="proxy"
        tone="bad"
        icon={CircleAlert}
        action={
          <Button size="xs" variant="outline" asChild>
            <Link to="/cameras/$cameraId/settings" params={{ cameraId: camera.id }}>
              Change port
            </Link>
          </Button>
        }
      >
        Frigate cannot reach this camera: port {camera.proxy_port} could not be opened.
      </Callout>,
    );
  }

  if (camera.capabilities.relative_move === false) {
    items.push(
      <Callout key="relative" tone="warn" icon={TriangleAlert}>
        The camera does not report RelativeMove, which corrections need. Small moves are emulated and may be
        less precise.
      </Callout>,
    );
  }

  if (camera.enabled && !camera.calibration) {
    items.push(
      <Callout key="calibration" tone="warn" icon={TriangleAlert}>
        Not calibrated. Until the camera learns how its motors move the picture, presets are reached but not
        corrected. Use Calibrate above; it takes a few minutes.
      </Callout>,
    );
  }

  if (items.length === 0) return null;
  return <div className="grid gap-2">{items}</div>;
}
