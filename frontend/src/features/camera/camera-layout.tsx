import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, Outlet } from '@tanstack/react-router';
import {
  ClipboardCopy,
  Crosshair,
  EllipsisVertical,
  FlaskConical,
  Loader2,
  Power,
  RefreshCw,
  Settings2,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { errorMessage } from '@/api/client';
import { cameraQuery, frigateConfigQuery } from '@/api/queries/cameras';
import type { Camera } from '@/api/types';
import { PageContainer } from '@/components/page-container';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { JOB_LABEL } from '@/components/job/job-events';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { CalibrateForm } from './calibrate-form';
import { CameraStatusChips } from './camera-status-chips';
import { copyText } from './clipboard';
import { DeleteCameraDialog } from './delete-camera-dialog';
import { isSimulated } from './preset-status';
import { useDiscover, useSetEnabled } from './use-camera-actions';
import { useCameraJob } from './use-camera-job';

function Address({ camera }: { camera: Camera }) {
  if (isSimulated(camera)) {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-info-bg px-1.5 py-0.5 text-xs font-medium text-info-ink">
        <FlaskConical className="size-3" aria-hidden />
        Simulated
      </span>
    );
  }
  return (
    <span className="rounded-md border px-1.5 py-0.5 font-mono text-xs">
      {camera.onvif_host}
      {camera.onvif_port ? `:${camera.onvif_port}` : ''}
    </span>
  );
}

function CalibrateButton({ camera }: { camera: Camera }) {
  const [open, setOpen] = useState(false);
  const { job, running } = useCameraJob(camera.id);
  if (running && job) {
    // The job panel and the picture show the progress; the header only says a job is on.
    return (
      <Button size="sm" variant="outline" disabled>
        <Loader2 className="animate-spin" />
        {JOB_LABEL[job.kind].running}
      </Button>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" disabled={!camera.enabled}>
          <Crosshair />
          Calibrate
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <div className="mb-3 grid gap-1">
          <p className="text-sm font-medium">Calibrate {camera.name}</p>
          <p className="text-xs text-muted-foreground">
            The camera makes about 30 small moves (1 to 4 minutes) to learn which way its motors move the
            picture, how big a step is and how much slack the gears have.
          </p>
        </div>
        <CalibrateForm camera={camera} emphasis="primary" onStarted={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function MoreMenu({ camera, onDelete }: { camera: Camera; onDelete: () => void }) {
  const queryClient = useQueryClient();
  const discover = useDiscover(camera);
  const setEnabled = useSetEnabled(camera.id);
  const virtual = camera.presets_mode === 'virtual';

  const copyConfig = async () => {
    try {
      const { yaml } = await queryClient.fetchQuery(frigateConfigQuery(camera.id));
      await copyText(yaml);
      toast.success('Frigate config copied');
    } catch (error) {
      toast.error(`Could not copy: ${errorMessage(error)}`);
    }
  };

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon-sm" aria-label="More actions">
              <EllipsisVertical />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>More actions</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem disabled={discover.isPending} onSelect={() => discover.mutate()}>
          <RefreshCw className={cn(discover.isPending && 'animate-spin')} />
          {virtual ? 'Check connection' : 'Reload presets'}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void copyConfig()}>
          <ClipboardCopy />
          Copy Frigate config
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={setEnabled.isPending}
          onSelect={() =>
            setEnabled.mutate(!camera.enabled, {
              onSuccess: (result) =>
                toast.success(result.camera.enabled ? `${camera.name} enabled` : `${camera.name} disabled`),
            })
          }
        >
          <Power />
          {camera.enabled ? 'Disable camera' : 'Enable camera'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 />
          Delete camera…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const TABS = [
  { to: '/cameras/$cameraId', label: 'Overview', exact: true },
  { to: '/cameras/$cameraId/activity', label: 'Activity', exact: false },
  { to: '/cameras/$cameraId/settings', label: 'Settings', exact: false },
] as const;

function CameraTabs({ cameraId }: { cameraId: string }) {
  return (
    <nav aria-label="Camera sections" className="-mb-px flex gap-4 border-b">
      {TABS.map((tab) => (
        <Link
          key={tab.to}
          to={tab.to}
          params={{ cameraId }}
          activeOptions={{ exact: tab.exact, includeSearch: false }}
          className="relative -mb-px border-b-2 border-transparent px-0.5 pb-2.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none data-[status=active]:border-foreground data-[status=active]:text-foreground"
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

/** Camera screens: header with status and actions, section tabs, then the page. */
export function CameraLayout({ cameraId }: { cameraId: string }) {
  const { data: camera } = useSuspenseQuery(cameraQuery(cameraId));
  const [deleting, setDeleting] = useState(false);

  return (
    <PageContainer className="gap-5">
      <header className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="grid min-w-0 flex-1 basis-60 gap-1.5">
            <h1
              className={cn(
                'truncate text-xl font-semibold tracking-tight',
                !camera.enabled && 'text-muted-foreground',
              )}
            >
              {camera.name}
            </h1>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              <span>{camera.driver_label}</span>
              <Address camera={camera} />
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!camera.calibration ? <CalibrateButton camera={camera} /> : null}
            <Button variant="outline" size="sm" asChild>
              <Link to="/cameras/$cameraId/settings" params={{ cameraId }}>
                <Settings2 />
                Settings
              </Link>
            </Button>
            <MoreMenu camera={camera} onDelete={() => setDeleting(true)} />
          </div>
        </div>
        <CameraStatusChips camera={camera} />
        <CameraTabs cameraId={cameraId} />
      </header>
      <Outlet />
      <DeleteCameraDialog camera={camera} open={deleting} onOpenChange={setDeleting} />
    </PageContainer>
  );
}
