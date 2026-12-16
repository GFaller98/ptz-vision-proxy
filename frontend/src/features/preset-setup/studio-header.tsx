import { Link } from '@tanstack/react-router';
import { ChevronDown, Crosshair, Loader2, Pencil, ScanSearch, Video } from 'lucide-react';
import { useState } from 'react';

import { PromptDialog } from '@/components/prompt-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

import { useStudio } from './studio-context';
import { StatusChip, VerdictChip } from './test-panel';
import { usePatchPreset } from './use-preset-mutations';
import { checkVerdict, useStudioTests } from './use-studio-tests';

/**
 * Studio header: preset name (renamable for presets saved in this app), its camera, the fine-align switch and
 * the Test menu with the latest result.
 */
export function StudioHeader() {
  const { preset, tests } = useStudio();
  const patch = usePatchPreset(preset.id);
  const { runAlign, runCheck, checking, aligning, busy } = useStudioTests();
  const [renaming, setRenaming] = useState(false);
  const latest = tests[0];
  const switchId = `fine-align-${preset.id}`;

  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5">
      <div className="flex min-w-0 flex-1 basis-60 flex-wrap items-center gap-x-2 gap-y-1">
        <h1 className="max-w-full truncate text-lg font-semibold tracking-tight">{preset.name}</h1>
        {preset.kind === 'virtual' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Rename preset"
                onClick={() => setRenaming(true)}
              >
                <Pencil />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Rename</TooltipContent>
          </Tooltip>
        ) : null}
        <Link
          to="/cameras/$cameraId"
          params={{ cameraId: preset.camera.id }}
          className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Video className="size-3" />
          <span className="truncate">{preset.camera.name}</span>
        </Link>
        {!preset.camera.calibrated ? (
          <Link
            to="/cameras/$cameraId"
            params={{ cameraId: preset.camera.id }}
            className="rounded-full bg-warning-bg px-2 py-0.5 text-xs text-warning-ink hover:underline"
          >
            Not calibrated: calibrate
          </Link>
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        <Switch
          id={switchId}
          checked={preset.alignment_enabled}
          disabled={patch.isPending}
          onCheckedChange={(checked) => patch.mutate({ alignment_enabled: checked })}
        />
        <Label htmlFor={switchId} className="text-sm font-normal">
          Fine-align when Frigate selects this preset
        </Label>
      </div>

      <div className="flex items-center gap-2">
        {latest?.check ? (
          <VerdictChip label={checkVerdict(latest.check).label} tone={checkVerdict(latest.check).tone} />
        ) : (
          <StatusChip status={preset.last_status} />
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" disabled={busy && !aligning}>
              {checking || aligning ? <Loader2 className="animate-spin" /> : null}
              Test
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={runAlign} disabled={busy}>
              <Crosshair />
              Go + align
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={runCheck} disabled={busy || checking}>
              <ScanSearch />
              Check without moving
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <PromptDialog
        open={renaming}
        onOpenChange={setRenaming}
        title="Rename preset"
        description="Frigate lists presets by name."
        label="Name"
        initialValue={preset.name}
        maxLength={255}
        submitLabel="Rename"
        onSubmit={(name) => patch.mutateAsync({ name })}
      />
    </header>
  );
}
