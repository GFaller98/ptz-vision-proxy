import {
  AlertTriangle,
  Camera as CameraIcon,
  Check,
  FlaskConical,
  Loader2,
  MoreHorizontal,
  Plus,
  Star,
  X,
} from 'lucide-react';
import { useState } from 'react';

import { useSimulate } from '@/api/mutations/jobs';
import type { LightingSlot, LightingState, Reference } from '@/api/types';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PromptDialog } from '@/components/prompt-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { fmtPct, plural } from '@/lib/format';
import { LIGHTING_STATES, lightingInfo } from '@/lib/lighting';
import { cn } from '@/lib/utils';

import { useStudio } from './studio-context';
import { LOW_CONFIDENCE } from './use-save-view';
import { useDeleteReference, usePatchReference } from './use-preset-mutations';

/** Live brightness this far from every sample of the state: suggest another sample. */
const BRIGHTNESS_GAP = 25;

type Dialog = { kind: 'rename' | 'delete'; reference: Reference } | null;

/**
 * The Views tab: one primary action ("Save this view") and the three lighting states as compact rows of
 * sample thumbnails. Suggested samples are reviewed inline; each thumbnail has a menu for the rest.
 */
export function ViewsPanel() {
  const { preset, save, nowState, liveLighting } = useStudio();
  const patch = usePatchReference(preset.id);
  const remove = useDeleteReference(preset.id);
  const [dialog, setDialog] = useState<Dialog>(null);
  const byId = new Map(preset.reference_list.map((r) => [r.id, r]));
  const slots: LightingSlot[] = LIGHTING_STATES.map(
    (state) =>
      preset.lighting_slots.find((slot) => slot.state === state.id) ?? {
        state: state.id,
        label: state.label,
        active_ids: [],
        suggested_ids: [],
        has_master: false,
        landmarks_ok: 0,
        landmarks_total: 0,
        stats: null,
      },
  );
  const covered = slots.filter((slot) => slot.active_ids.length > 0).length;
  const target = save.target;
  const overridden = target !== null && target !== nowState;

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-2">
        <Button
          size="lg"
          className="w-full"
          onClick={() => void save.saveView()}
          disabled={save.saving}
          aria-keyshortcuts="S"
        >
          {save.saving ? <Loader2 className="animate-spin" /> : <CameraIcon />}
          {save.saving
            ? 'Saving this view…'
            : target
              ? `Save as ${lightingInfo(target).label}`
              : 'Save this view'}
          <Kbd className="ml-auto bg-primary-foreground/15 text-primary-foreground">S</Kbd>
        </Button>
        {overridden ? (
          <p className="flex items-center gap-1.5 rounded-md bg-info-bg px-2 py-1 text-xs text-info-ink">
            <span className="min-w-0 flex-1">
              Saving to {lightingInfo(target).label}
              {nowState ? (
                <>
                  {' '}
                  although the camera sees <NowState state={nowState} />
                </>
              ) : null}
              .
            </span>
            <button
              type="button"
              onClick={() => save.setTarget(null)}
              className="shrink-0 font-medium underline-offset-2 hover:underline"
            >
              Use detected
            </button>
          </p>
        ) : null}
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {overridden ? null : nowState ? (
            <>
              Camera sees <NowState state={nowState} />
              {liveLighting?.borderline ? (
                <span className="text-warning-ink">· close to another state</span>
              ) : null}
            </>
          ) : (
            'Stored in the lighting the camera sees now.'
          )}
          <span className="tabular ml-auto">{covered} of 3 covered</span>
        </p>
      </div>

      <PendingCallout />
      <MainPromptCallout onMakeMain={(reference) => patch.mutate({ id: reference.id, is_master: true })} />

      <div className="divide-y rounded-lg border bg-card">
        {slots.map((slot) => (
          <LightingRow
            key={slot.state}
            slot={slot}
            samples={slot.active_ids.map((id) => byId.get(id)).filter((r): r is Reference => Boolean(r))}
            suggested={slot.suggested_ids.map((id) => byId.get(id)).filter((r): r is Reference => Boolean(r))}
            brightnessGap={
              nowState === slot.state &&
              liveLighting?.brightness != null &&
              slot.active_ids.length > 0 &&
              slot.active_ids.every((id) => {
                const brightness = byId.get(id)?.lighting?.brightness;
                return (
                  brightness == null || Math.abs(brightness - (liveLighting.brightness ?? 0)) > BRIGHTNESS_GAP
                );
              })
            }
            onApprove={(reference) => patch.mutate({ id: reference.id, status: 'active' })}
            onDiscard={(reference) => remove.mutate(reference.id)}
            onMakeMain={(reference) => patch.mutate({ id: reference.id, is_master: true })}
            onMove={(reference, state) => patch.mutate({ id: reference.id, state })}
            onRename={(reference) => setDialog({ kind: 'rename', reference })}
            onDelete={(reference) => setDialog({ kind: 'delete', reference })}
          />
        ))}
      </div>

      <PromptDialog
        open={dialog?.kind === 'rename'}
        onOpenChange={(open) => !open && setDialog(null)}
        title="Rename sample"
        label="Name"
        initialValue={dialog?.reference.label}
        maxLength={100}
        submitLabel="Rename"
        onSubmit={(label) => (dialog ? patch.mutateAsync({ id: dialog.reference.id, label }) : undefined)}
      />
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={`Delete “${dialog?.reference.label ?? ''}”?`}
        description={
          dialog?.reference.is_master
            ? 'This is the main sample. Landmarks move to the next sample (daylight first). If it is the last sample, the landmarks are deleted too.'
            : 'Alignment stops using this sample. The picture is deleted.'
        }
        confirmLabel="Delete sample"
        destructive
        onConfirm={() => (dialog ? remove.mutateAsync(dialog.reference.id) : undefined)}
      />
    </div>
  );
}

function NowState({ state }: { state: LightingState }) {
  const info = lightingInfo(state);
  const Icon = info.icon;
  return (
    <span className="inline-flex items-center gap-1 font-medium text-foreground">
      <Icon className="size-3.5" />
      {info.label}
    </span>
  );
}

function PendingCallout() {
  const { save } = useStudio();
  if (!save.pending) return null;
  const { estimate, lighting } = save.pending;
  if (save.expired) {
    return (
      <Callout tone="danger" title="This picture has expired">
        <p>Pictures are kept for 10 minutes. Take a new one.</p>
        <div className="mt-2 flex gap-2">
          <Button size="sm" onClick={() => void save.saveView()} disabled={save.saving}>
            Take a new one
          </Button>
          <Button size="sm" variant="ghost" onClick={save.discardPending}>
            Dismiss
          </Button>
        </div>
      </Callout>
    );
  }
  return (
    <Callout
      tone="warning"
      title={`Check the alignment of this ${lighting.state ? lightingInfo(lighting.state).label.toLowerCase() : ''} sample`}
    >
      <p>
        The match with your saved samples was not confident (
        <span className="tabular">{fmtPct(estimate.confidence)}</span>
        {estimate.confidence < LOW_CONFIDENCE ? ', below 50%' : ''}). Line it up before it is saved.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => save.setAlignOpen(true)}>
          Check alignment
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={save.saving}
          onClick={() => void save.savePending([estimate.dx, estimate.dy])}
        >
          Save anyway
        </Button>
        <Button size="sm" variant="ghost" onClick={save.discardPending}>
          Discard
        </Button>
      </div>
    </Callout>
  );
}

function MainPromptCallout({ onMakeMain }: { onMakeMain: (reference: Reference) => void }) {
  const { save } = useStudio();
  const reference = save.promptMain;
  if (!reference) return null;
  return (
    <Callout tone="info" title="Make this daylight sample the main view?">
      <p>Landmarks are graded on the main sample. Daylight shows the most detail.</p>
      <div className="mt-2 flex gap-2">
        <Button
          size="sm"
          onClick={() => {
            onMakeMain(reference);
            save.dismissPromptMain();
          }}
        >
          Make main
        </Button>
        <Button size="sm" variant="ghost" onClick={save.dismissPromptMain}>
          Keep the current one
        </Button>
      </div>
    </Callout>
  );
}

function Callout({
  tone,
  title,
  children,
}: {
  tone: 'warning' | 'danger' | 'info';
  title: string;
  children: React.ReactNode;
}) {
  const tones = {
    warning: 'border-warning/40 bg-warning-bg text-warning-ink',
    danger: 'border-danger/40 bg-danger-bg text-danger-ink',
    info: 'border-info/30 bg-info-bg text-info-ink',
  } as const;
  return (
    <div role="status" className={cn('rounded-lg border px-3 py-2.5 text-xs leading-relaxed', tones[tone])}>
      <p className="flex items-center gap-1.5 text-sm font-medium">
        {tone !== 'info' ? <AlertTriangle className="size-4 shrink-0" /> : null}
        {title}
      </p>
      <div className="mt-1 text-foreground/80">{children}</div>
    </div>
  );
}

interface LightingRowProps {
  slot: LightingSlot;
  samples: Reference[];
  suggested: Reference[];
  brightnessGap: boolean;
  onApprove: (reference: Reference) => void;
  onDiscard: (reference: Reference) => void;
  onMakeMain: (reference: Reference) => void;
  onMove: (reference: Reference, state: LightingState) => void;
  onRename: (reference: Reference) => void;
  onDelete: (reference: Reference) => void;
}

function LightingRow({ slot, samples, suggested, brightnessGap, ...actions }: LightingRowProps) {
  const { nowState, camera, save, view, shownSample, showView } = useStudio();
  const simulate = useSimulate(camera?.id ?? '');
  const info = lightingInfo(slot.state);
  const Icon = info.icon;
  const now = nowState === slot.state;
  const missing = samples.length === 0;
  // The row "Save this view" stores into: the chosen one, else the detected one.
  const chosen = save.target === slot.state;
  const receiving = chosen || (save.target === null && now);
  const nowLabel = nowState ? lightingInfo(nowState).label.toLowerCase() : null;

  return (
    <section
      aria-label={info.label}
      data-state={slot.state}
      data-target={receiving || undefined}
      className={cn('flex flex-col gap-2 px-3 py-3 transition-colors', chosen && 'bg-primary/5')}
    >
      <header className="flex items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-pressed={chosen}
              aria-label={chosen ? `Stop saving to ${info.label}` : `Save new views to ${info.label}`}
              onClick={() => save.setTarget(chosen ? null : slot.state)}
              className="-m-1 flex min-w-0 flex-1 items-center gap-2 rounded-md p-1 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-md',
                  missing ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary',
                )}
              >
                <Icon className="size-4" />
              </span>
              <span className="text-sm font-medium">{info.label}</span>
              {now ? (
                <span className="rounded-full bg-success-bg px-1.5 py-px text-[10px] font-semibold tracking-wide text-success-ink uppercase">
                  Now
                </span>
              ) : null}
              {chosen ? (
                <span className="rounded-full bg-primary/15 px-1.5 py-px text-[10px] font-semibold tracking-wide text-primary uppercase">
                  Saving here
                </span>
              ) : null}
              <span className="ml-auto flex items-center gap-1.5 text-xs">
                {suggested.length ? (
                  <span className="flex items-center gap-1 text-warning-ink">
                    <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                    {suggested.length} to review
                  </span>
                ) : null}
                {missing ? (
                  <span className="text-muted-foreground">Missing</span>
                ) : (
                  <span className="text-muted-foreground">{samples.length} saved</span>
                )}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-64">
            {chosen
              ? 'Click again to save into the lighting the camera detects.'
              : now
                ? 'The camera detects this lighting. Click to keep saving here even if it changes.'
                : `Save new views here${nowLabel ? `, although the camera sees ${nowLabel}` : ''}.`}
          </TooltipContent>
        </Tooltip>
        {camera?.driver === 'simulation' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Simulate ${info.label.toLowerCase()}`}
                onClick={() => simulate.mutate({ lighting: slot.state })}
                disabled={simulate.isPending}
              >
                <FlaskConical />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Switch the simulated camera to {info.label.toLowerCase()}</TooltipContent>
          </Tooltip>
        ) : null}
      </header>

      {
        <div className="flex flex-wrap gap-1.5">
          {samples.map((reference) => (
            <SampleThumb
              key={reference.id}
              reference={reference}
              selected={view === slot.state && shownSample?.id === reference.id}
              onShow={() => showView(slot.state, reference.id)}
              {...actions}
            />
          ))}
          {suggested.map((reference) => (
            <SuggestedThumb
              key={reference.id}
              reference={reference}
              onApprove={() => actions.onApprove(reference)}
              onDiscard={() => actions.onDiscard(reference)}
            />
          ))}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`Add a ${info.label} view`}
                onClick={() => void save.saveView(slot.state)}
                disabled={save.saving}
                className={cn(
                  'flex aspect-video w-[72px] items-center justify-center rounded-md border border-dashed text-muted-foreground transition-colors hover:border-primary hover:text-primary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                  receiving && 'border-primary/60 text-primary',
                )}
              >
                <Plus className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">
              {now || !nowLabel
                ? 'Save this view here'
                : `Save this view as ${info.label.toLowerCase()}, although the camera sees ${nowLabel}`}
            </TooltipContent>
          </Tooltip>
        </div>
      }

      {missing && !now ? <p className="text-xs text-muted-foreground">{info.hint}</p> : null}
      {brightnessGap ? (
        <p className="text-xs text-warning-ink">
          This lighting looks different from your samples. Another sample will help.
        </p>
      ) : null}
      {!missing && slot.landmarks_total > 0 ? (
        <p className="text-xs text-muted-foreground">
          <span className="tabular">
            {slot.landmarks_ok}/{slot.landmarks_total}
          </span>{' '}
          landmarks usable in this lighting
          {slot.stats ? <SlotStatsLine slot={slot} /> : null}
        </p>
      ) : null}
    </section>
  );
}

function SlotStatsLine({ slot }: { slot: LightingSlot }) {
  const stats = slot.stats;
  if (!stats) return null;
  const parts: string[] = [];
  if (stats.own) parts.push(`own sample ${fmtPct(stats.own.aligned_rate)} aligned`);
  if (stats.borrowed) parts.push(`borrowed ${fmtPct(stats.borrowed.aligned_rate)}`);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-default">
          {' '}
          · {plural(stats.runs, 'run')}, {fmtPct(stats.aligned_rate)} aligned
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">
        Last 30 days in this lighting.
        {parts.length ? ` With ${parts.join(', ')}.` : ''}
        {stats.median_confidence != null ? ` Median confidence ${stats.median_confidence.toFixed(2)}.` : ''}
      </TooltipContent>
    </Tooltip>
  );
}

function SampleThumb({
  reference,
  selected,
  onShow,
  onMakeMain,
  onMove,
  onRename,
  onDelete,
}: {
  reference: Reference;
  selected: boolean;
  onShow: () => void;
} & Pick<LightingRowProps, 'onMakeMain' | 'onMove' | 'onRename' | 'onDelete'>) {
  return (
    <div className="group/thumb relative" data-sample={reference.id}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={onShow}
            aria-label={`Show ${reference.label}${reference.is_master ? ' (main sample)' : ''}`}
            aria-pressed={selected}
            className={cn(
              'block aspect-video w-[72px] overflow-hidden rounded-md bg-stage ring-offset-background transition-shadow outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
              selected && 'ring-2 ring-primary ring-offset-1',
            )}
          >
            <img
              src={reference.image_url}
              alt=""
              loading="lazy"
              className="size-full object-cover"
              draggable={false}
            />
          </button>
        </TooltipTrigger>
        <TooltipContent>
          {reference.label}
          {reference.is_master ? ' · main' : ''}
          {reference.state_source === 'manual' ? ' · placed by hand' : ''}
          {reference.use_count ? ` · used ${reference.use_count}×` : ''}
        </TooltipContent>
      </Tooltip>
      {reference.is_master ? (
        <span
          className="pointer-events-none absolute top-0.5 left-0.5 flex size-4 items-center justify-center rounded-sm bg-black/65 text-amber-300"
          aria-hidden
        >
          <Star className="size-2.5 fill-current" />
        </span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Actions for ${reference.label}`}
            className="absolute top-0.5 right-0.5 flex size-5 items-center justify-center rounded-sm bg-black/65 text-white opacity-0 transition-opacity group-focus-within/thumb:opacity-100 group-hover/thumb:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontal className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem disabled={reference.is_master} onSelect={() => onMakeMain(reference)}>
            <Star />
            Make main
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={reference.state ?? undefined}
                onValueChange={(state) => onMove(reference, state as LightingState)}
              >
                {LIGHTING_STATES.map((state) => {
                  const Icon = state.icon;
                  return (
                    <DropdownMenuRadioItem key={state.id} value={state.id}>
                      <Icon />
                      {state.label}
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelect={() => onRename(reference)}>Rename</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => onDelete(reference)}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function SuggestedThumb({
  reference,
  onApprove,
  onDiscard,
}: {
  reference: Reference;
  onApprove: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-1" data-suggested={reference.id}>
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="aspect-video w-[72px] overflow-hidden rounded-md bg-stage ring-2 ring-warning">
            <img
              src={reference.image_url}
              alt={`Suggested: ${reference.label}`}
              className="size-full object-cover"
            />
          </div>
        </TooltipTrigger>
        <TooltipContent className="max-w-60">
          Seen during an alignment in new lighting. Approve it to use it for matching.
        </TooltipContent>
      </Tooltip>
      <div className="flex gap-1">
        <Button
          size="icon-xs"
          variant="outline"
          aria-label={`Approve ${reference.label}`}
          onClick={onApprove}
        >
          <Check />
        </Button>
        <Button size="icon-xs" variant="ghost" aria-label={`Discard ${reference.label}`} onClick={onDiscard}>
          <X />
        </Button>
      </div>
    </div>
  );
}
