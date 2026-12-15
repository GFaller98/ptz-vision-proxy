import { Brush, Clock, Crosshair, Loader2, MoreHorizontal, Sparkles, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { Landmark, Reference } from '@/api/types';
import { PromptDialog } from '@/components/prompt-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { lightingInfo } from '@/lib/lighting';
import { plural } from '@/lib/format';
import { cn } from '@/lib/utils';

import { GRADE } from './grade';
import { useStudio } from './studio-context';
import { useDeleteLandmark, usePatchLandmark, useSuggestLandmarks } from './use-preset-mutations';

/**
 * The Landmarks tab: the boxes on the canvas as a list. Hovering a row highlights its box, clicking selects it.
 * Each row shows the grade and reason, whether every other sample recognises it, an enable switch and a menu.
 * Dead zones get a short summary at the bottom.
 */
export function LandmarksPanel() {
  const studio = useStudio();
  const { preset, hasMaster, save, activeSamples, deadZones } = studio;
  const patch = usePatchLandmark(preset.id);
  const remove = useDeleteLandmark(preset.id);
  const suggest = useSuggestLandmarks(preset.id);
  const [renaming, setRenaming] = useState<Landmark | null>(null);
  const others = activeSamples.filter((r) => !r.is_master);
  const usable = preset.landmark_list.filter((m) => m.enabled && m.badge !== 'red').length;

  const suggestMore = async () => {
    if (!hasMaster) {
      // Saving the first view suggests landmarks on its own.
      await save.saveView();
      return;
    }
    suggest.mutate(undefined, {
      onSuccess: ({ added }) =>
        added
          ? toast.success(`Added ${plural(added, 'landmark')}`)
          : toast.message('No more distinctive spots found', {
              description: 'Click a detail on the picture to add one yourself.',
            }),
    });
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-2">
        <p className="text-sm">
          <span className="tabular font-medium">{usable}</span>{' '}
          <span className="text-muted-foreground">usable of {preset.landmark_list.length}</span>
        </p>
        <div className="ml-auto flex gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="sm" variant="outline" onClick={() => studio.setTool('landmark')}>
                <Crosshair />
                Add
              </Button>
            </TooltipTrigger>
            <TooltipContent>Then click a fixed detail on the picture (L)</TooltipContent>
          </Tooltip>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void suggestMore()}
            disabled={suggest.isPending || save.saving}
          >
            {suggest.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />}
            Suggest
          </Button>
        </div>
      </div>

      {preset.landmark_list.length === 0 ? (
        <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          <p className="font-medium text-foreground">No landmarks yet</p>
          <p className="mt-1">
            Landmarks are small fixed details (a post, a sign, a window corner) the app finds again to measure
            the view. Press <span className="font-medium">Suggest</span> or click on the picture with the
            landmark tool.
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-1" aria-label="Landmarks">
          {preset.landmark_list.map((landmark, index) => (
            <LandmarkRow
              key={landmark.id}
              landmark={landmark}
              number={index + 1}
              others={others}
              onToggle={(enabled) => patch.mutate({ id: landmark.id, enabled })}
              onRename={() => setRenaming(landmark)}
              onDelete={() => {
                if (studio.selectedId === landmark.id) studio.setSelectedId(null);
                remove.mutate(landmark.id);
              }}
            />
          ))}
        </ul>
      )}

      <section aria-label="Dead zones" className="rounded-lg border bg-card px-3 py-3">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium">Dead zones</h3>
          <span className="text-xs text-muted-foreground">
            {deadZones.cells.length ? plural(deadZones.cells.length, 'cell') : 'none'}
          </span>
          {deadZones.saving ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Areas that move on their own (a TV, plants, the street) are ignored when matching.
        </p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Button size="xs" variant="outline" onClick={() => studio.setTool('deadzone')}>
            <Brush />
            Paint (D)
          </Button>
          {preset.overlay_cells.length > 0 ? (
            <Button
              size="xs"
              variant="outline"
              onClick={deadZones.ignoreClock}
              disabled={deadZones.clockMarked}
            >
              <Clock />
              {deadZones.clockMarked ? 'Clock ignored' : 'Ignore the clock'}
            </Button>
          ) : null}
          {deadZones.cells.length ? (
            <Button size="xs" variant="ghost" onClick={deadZones.clear}>
              Clear all
            </Button>
          ) : null}
        </div>
      </section>

      <PromptDialog
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
        title="Rename landmark"
        label="Name"
        initialValue={renaming?.label}
        maxLength={100}
        submitLabel="Rename"
        onSubmit={(label) => (renaming ? patch.mutateAsync({ id: renaming.id, label }) : undefined)}
      />
    </div>
  );
}

function LandmarkRow({
  landmark,
  number,
  others,
  onToggle,
  onRename,
  onDelete,
}: {
  landmark: Landmark;
  number: number;
  others: Reference[];
  onToggle: (enabled: boolean) => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const { selectedId, setSelectedId, hoveredId, setHoveredId, setTool, tool } = useStudio();
  const grade = GRADE[landmark.badge];
  const selected = selectedId === landmark.id;
  const hovered = hoveredId === landmark.id;

  return (
    <li
      data-landmark-row={landmark.id}
      onPointerEnter={() => setHoveredId(landmark.id)}
      onPointerLeave={() => setHoveredId(null)}
      className={cn(
        'group/row flex items-start gap-2.5 rounded-md px-2 py-2 transition-colors',
        (selected || hovered) && 'bg-accent',
        selected && 'ring-1 ring-primary/40',
      )}
    >
      <span
        className={cn(
          'tabular mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-[4px] text-[11px] font-semibold',
          grade.chip,
        )}
        aria-hidden
      >
        {number}
      </span>
      <button
        type="button"
        className="min-w-0 flex-1 text-left outline-none focus-visible:underline"
        onClick={() => {
          setSelectedId(landmark.id);
          if (tool === 'deadzone') setTool('select');
        }}
        aria-pressed={selected}
      >
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <span className="truncate">{landmark.label}</span>
          <span className={cn('shrink-0 text-xs font-normal', grade.ink)}>{grade.label}</span>
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{landmark.reason}</span>
        {others.length ? (
          <span className="mt-1 flex items-center gap-1">
            {others.map((reference) => {
              const check = landmark.per_reference[reference.id] as { ok?: boolean } | undefined;
              const ok = check?.ok === true;
              const Icon = reference.state ? lightingInfo(reference.state).icon : null;
              return (
                <Tooltip key={reference.id}>
                  <TooltipTrigger asChild>
                    <span
                      className={cn(
                        'inline-flex h-4 items-center gap-0.5 rounded-sm px-1 text-[10px]',
                        ok ? 'bg-success-bg text-success-ink' : 'bg-danger-bg text-danger-ink',
                      )}
                    >
                      {Icon ? <Icon className="size-2.5" /> : null}
                      {ok ? '✓' : '✕'}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {ok ? 'Recognisable' : 'Not recognisable'} in “{reference.label}”
                  </TooltipContent>
                </Tooltip>
              );
            })}
          </span>
        ) : null}
      </button>
      <Switch
        checked={landmark.enabled}
        onCheckedChange={onToggle}
        aria-label={`Use landmark ${number}`}
        className="mt-0.5"
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon-xs" variant="ghost" aria-label={`More for landmark ${number}`}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onRename}>Rename</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}
