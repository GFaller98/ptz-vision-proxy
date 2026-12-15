import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  CircleOff,
  Crosshair,
  EllipsisVertical,
  ImageOff,
  Loader2,
  Navigation,
  PencilLine,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';

import { useAlign } from '@/api/mutations/jobs';
import { presetQuery } from '@/api/queries/preset';
import type { Camera, Preset } from '@/api/types';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { DeletePresetDialog, RenamePresetDialog } from '@/features/virtual-presets/preset-dialogs';
import { ago } from '@/lib/format';
import { LIGHTING_STATES } from '@/lib/lighting';
import { useInView } from '@/lib/use-in-view';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';

import { coveredStates, lastResult, lastResultDetails, SETUP } from './preset-status';
import { StatusChip } from './status-chip';
import { useGotoPreset } from './use-camera-actions';

/** The preset's main saved view. Fetched only when the card is on screen and the preset has a saved view. */
function Thumbnail({ preset }: { preset: Preset }) {
  const [ref, inView] = useInView<HTMLDivElement>({ rootMargin: '300px' });
  const hasView = preset.references > 0;
  const { data: master, isPending } = useQuery({
    ...presetQuery(preset.id),
    enabled: hasView && inView,
    staleTime: 60_000,
    select: (detail) => detail.reference_list.find((r) => r.is_master) ?? detail.reference_list[0] ?? null,
  });
  const [failed, setFailed] = useState(false);

  return (
    <div ref={ref} className="relative aspect-video overflow-hidden bg-stage">
      {!hasView ? (
        <div className="flex size-full flex-col items-center justify-center gap-1.5 text-zinc-500">
          <ImageOff className="size-5" aria-hidden />
          <span className="text-xs">No saved view yet</span>
        </div>
      ) : master && !failed ? (
        <img
          src={master.image_url}
          alt={`Saved view of ${preset.name}`}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      ) : isPending && !failed ? (
        <Skeleton className="size-full rounded-none bg-zinc-800/80" />
      ) : (
        <div className="flex size-full items-center justify-center text-zinc-500">
          <ImageOff className="size-5" aria-label="Picture not available" />
        </div>
      )}
    </div>
  );
}

function LightingCoverage({ preset }: { preset: Preset }) {
  const covered = coveredStates(preset);
  return (
    <div className="flex items-center gap-0.5" aria-label="Lighting coverage">
      {LIGHTING_STATES.map((state) => {
        const has = covered.has(state.id);
        const Icon = state.icon;
        return (
          <Tooltip key={state.id}>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                aria-label={`${state.label}: ${has ? 'saved' : 'missing'}`}
                className={cn(
                  'flex size-6 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  has ? 'bg-foreground/8 text-foreground' : 'text-muted-foreground/45',
                )}
              >
                <Icon className="size-3.5" aria-hidden />
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {state.label}: {has ? 'saved view' : 'no saved view yet'}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

function ResultLine({ preset }: { preset: Preset }) {
  const now = useNow(30_000);
  const result = lastResult(preset);
  if (!result) return <span className="text-xs text-muted-foreground">Not run yet</span>;
  const { message, fromFrigate } = lastResultDetails(preset);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          // Chip over the time: next to three buttons a narrow card has no room for both on one line.
          className="flex max-w-full min-w-0 flex-col items-start gap-0.5 text-xs outline-none"
        >
          <StatusChip tone={result.tone} className="h-5 px-1.5 text-[11px]">
            {result.label}
          </StatusChip>
          <span className="max-w-full truncate text-[11px] text-muted-foreground">
            {ago(preset.last_run_at, now)}
            {fromFrigate ? ' · from Frigate' : ''}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        {message ?? result.label}
        {fromFrigate ? <p className="opacity-80">Frigate called this preset.</p> : null}
      </TooltipContent>
    </Tooltip>
  );
}

export interface PresetCardProps {
  camera: Camera;
  preset: Preset;
  /** A job runs on this camera: moving actions wait. */
  busy: boolean;
}

/** One preset: its saved view, setup state, lighting coverage, last result and actions. */
export function PresetCard({ camera, preset, busy }: PresetCardProps) {
  const align = useAlign(preset.id, camera.id);
  const goto = useGotoPreset(camera.id);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const setup = SETUP[preset.setup];
  const virtual = preset.kind === 'virtual';
  const canAlign = camera.enabled && !busy && preset.setup !== 'needs_reference';
  const alignBlocked = !camera.enabled
    ? 'The camera is disabled'
    : busy
      ? 'Wait for the running job'
      : preset.setup === 'needs_reference'
        ? 'Save a view in the studio first'
        : null;

  return (
    <article
      aria-label={preset.name}
      className="group/preset flex flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs transition-shadow focus-within:shadow-md hover:shadow-md"
    >
      <Link
        to="/presets/$presetId"
        params={{ presetId: preset.id }}
        tabIndex={-1}
        aria-hidden
        className="block"
      >
        <Thumbnail preset={preset} />
      </Link>
      <div className="flex flex-1 flex-col gap-2.5 p-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <Link
              to="/presets/$presetId"
              params={{ presetId: preset.id }}
              className="block truncate text-sm font-semibold outline-none hover:underline focus-visible:underline"
            >
              {preset.name}
            </Link>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <StatusChip tone={setup.tone} tooltip={setup.hint} className="h-5 px-1.5 text-[11px]">
                {setup.label}
              </StatusChip>
              {preset.suggested_references > 0 ? (
                <Link
                  to="/presets/$presetId"
                  params={{ presetId: preset.id }}
                  className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <StatusChip tone="warn" className="h-5 px-1.5 text-[11px] hover:underline">
                    <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                    {preset.suggested_references} to review
                  </StatusChip>
                </Link>
              ) : null}
              {!preset.alignment_enabled ? (
                <StatusChip
                  tone="muted"
                  icon={CircleOff}
                  tooltip="Frigate can still call this preset, but the view is not fine-aligned."
                  className="h-5 px-1.5 text-[11px]"
                >
                  Alignment off
                </StatusChip>
              ) : null}
            </div>
          </div>
          <LightingCoverage preset={preset} />
        </div>

        <div className="mt-auto flex items-center gap-1.5">
          <div className="min-w-0 flex-1 overflow-hidden pr-1">
            <ResultLine preset={preset} />
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A span keeps the tooltip working while the button is disabled. */}
              <span tabIndex={canAlign ? -1 : 0}>
                <Button
                  size="icon-sm"
                  aria-label={`Go to ${preset.name} and align`}
                  disabled={!canAlign || align.isPending}
                  onClick={() => align.mutate({ skip_goto: false })}
                >
                  {align.isPending ? <Loader2 className="animate-spin" /> : <Crosshair />}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{alignBlocked ?? 'Go to the preset and fine-align'}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline" size="icon-sm" asChild>
                <Link
                  to="/presets/$presetId"
                  params={{ presetId: preset.id }}
                  aria-label={`Open the studio for ${preset.name}`}
                >
                  <SlidersHorizontal />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {preset.setup === 'ready' ? 'Open studio' : 'Set up in the studio'}
            </TooltipContent>
          </Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`More actions for ${preset.name}`}>
                <EllipsisVertical />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem
                disabled={!camera.enabled || busy || goto.isPending}
                onSelect={() => goto.mutate(preset.id)}
              >
                <Navigation />
                Go to preset only
              </DropdownMenuItem>
              {virtual ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setRenaming(true)}>
                    <PencilLine />
                    Rename…
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" disabled={busy} onSelect={() => setDeleting(true)}>
                    <Trash2 />
                    Delete…
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {virtual ? (
        <>
          <RenamePresetDialog preset={preset} open={renaming} onOpenChange={setRenaming} />
          <DeletePresetDialog preset={preset} open={deleting} onOpenChange={setDeleting} />
        </>
      ) : null}
    </article>
  );
}
