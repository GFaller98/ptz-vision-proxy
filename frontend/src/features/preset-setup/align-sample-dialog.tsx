import { ImageOff, RotateCcw } from 'lucide-react';
import { useState } from 'react';

import type { Capture, LightingState, Reference } from '@/api/types';
import { FrameViewer } from '@/components/frame-viewer';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { fmtSignedPx } from '@/lib/format';
import { LIGHTING_STATES } from '@/lib/lighting';

import { useStudio } from './studio-context';
import type { Shift } from './studio-geometry';

/**
 * Line up a new sample by hand when the automatic estimate was not confident. The new picture is the base; a
 * saved sample is drawn over it as a ghost that the user drags (or nudges with the arrow keys, 1 px, Shift
 * 10 px) until the two match. The ghost `r` is drawn at `offset - r.offset`, so the saved offset stays
 * relative to the main sample whichever sample is used as the ghost.
 */
export function AlignSampleDialog() {
  const { save, activeSamples } = useStudio();
  const pending = save.pending;
  return (
    <Dialog open={save.alignOpen && pending !== null} onOpenChange={save.setAlignOpen}>
      <DialogContent className="sm:max-w-4xl">
        {pending ? (
          <AlignBody
            key={pending.capture_id}
            capture={pending}
            intendedState={save.pendingState}
            samples={activeSamples}
            saving={save.saving}
            onCancel={() => save.setAlignOpen(false)}
            onSave={(offset, state) => void save.savePending(offset, state)}
            onRetake={() => {
              save.setAlignOpen(false);
              void save.saveView();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function AlignBody({
  capture,
  intendedState,
  samples,
  saving,
  onCancel,
  onSave,
  onRetake,
}: {
  capture: Capture;
  /** The lighting state the user chose before saving; the detected one when they did not. */
  intendedState: LightingState | undefined;
  samples: Reference[];
  saving: boolean;
  onCancel: () => void;
  onSave: (offset: Shift, state: LightingState | undefined) => void;
  onRetake: () => void;
}) {
  const estimate: Shift = [Math.round(capture.estimate.dx), Math.round(capture.estimate.dy)];
  const initialGhost =
    samples.find((r) => r.id === capture.estimate.reference_id) ??
    samples.find((r) => r.is_master) ??
    samples[0];
  const [ghostId, setGhostId] = useState(initialGhost?.id ?? '');
  const ghost = samples.find((r) => r.id === ghostId) ?? initialGhost;
  const [offset, setOffset] = useState<Shift>(estimate);
  const [blend, setBlend] = useState<'normal' | 'difference'>('normal');
  const [opacity, setOpacity] = useState(0.5);
  const detected = capture.lighting.state ?? undefined;
  const [state, setState] = useState<LightingState | undefined>(intendedState ?? detected);
  const [expired, setExpired] = useState(false);

  const ghostOffset: [number, number] = ghost
    ? [offset[0] - ghost.offset[0], offset[1] - ghost.offset[1]]
    : [offset[0], offset[1]];

  return (
    <>
      <DialogHeader>
        <DialogTitle>Line up the new sample</DialogTitle>
        <DialogDescription>
          Drag the ghost until it matches the picture, or use the arrow keys (Shift for 10 px). Difference
          turns matching areas black.
        </DialogDescription>
      </DialogHeader>

      {expired ? (
        <div className="flex aspect-video flex-col items-center justify-center gap-3 rounded-md bg-muted text-center">
          <ImageOff className="size-8 text-muted-foreground" />
          <p className="text-sm font-medium">This picture has expired</p>
          <Button size="sm" onClick={onRetake}>
            Take a new one
          </Button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-md">
          <FrameViewer
            base={capture.capture_url}
            frame={{ width: capture.width, height: capture.height }}
            overlay={ghost ? { src: ghost.image_url, opacity, blend, offset: ghostOffset } : null}
            draggableOverlay
            onOverlayOffsetChange={([dx, dy]) =>
              setOffset([dx + (ghost?.offset[0] ?? 0), dy + (ghost?.offset[1] ?? 0)])
            }
            cursor="move"
            aria-label="New picture with the saved sample as a ghost"
          />
          {/* The capture is kept for 10 minutes; a hidden probe notices when it is gone. */}
          <img src={capture.capture_url} alt="" hidden onError={() => setExpired(true)} />
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ghost">Ghost</Label>
          <Select value={ghost?.id} onValueChange={setGhostId}>
            <SelectTrigger id="ghost" className="w-full">
              <SelectValue placeholder="Saved sample" />
            </SelectTrigger>
            <SelectContent>
              {samples.map((sample) => (
                <SelectItem key={sample.id} value={sample.id}>
                  {sample.label}
                  {sample.is_master ? ' (main)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={blend}
          onValueChange={(value) => value && setBlend(value as 'normal' | 'difference')}
          aria-label="Blend"
        >
          <ToggleGroupItem value="normal">Fade</ToggleGroupItem>
          <ToggleGroupItem value="difference">Difference</ToggleGroupItem>
        </ToggleGroup>
        <div className="flex flex-col gap-2">
          <Label>Ghost opacity</Label>
          <Slider
            aria-label="Ghost opacity"
            min={10}
            max={100}
            step={5}
            value={[Math.round(opacity * 100)]}
            onValueChange={([value]) => setOpacity((value ?? 50) / 100)}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <span className="tabular">
          Offset {fmtSignedPx(offset[0], 0)} horizontal, {fmtSignedPx(offset[1], 0)} vertical
        </span>
        <span className="text-xs text-muted-foreground">
          Estimate {fmtSignedPx(estimate[0], 0)}, {fmtSignedPx(estimate[1], 0)} ({capture.estimate.method})
        </span>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => setOffset(estimate)}
          disabled={offset[0] === estimate[0] && offset[1] === estimate[1]}
        >
          <RotateCcw />
          Back to the estimate
        </Button>
        <span className="ml-auto hidden items-center gap-1 text-xs text-muted-foreground sm:flex">
          <Kbd>←</Kbd>
          <Kbd>→</Kbd>
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> 1 px
        </span>
      </div>

      <DialogFooter className="items-center gap-2 sm:justify-between">
        <div className="flex items-center gap-2">
          <Label htmlFor="save-to" className="text-sm font-normal text-muted-foreground">
            Save to
          </Label>
          <Select value={state} onValueChange={(value) => setState(value as LightingState)}>
            <SelectTrigger id="save-to" size="sm" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LIGHTING_STATES.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.label}
                  {item.id === detected ? ' (detected)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={onCancel}>
            Later
          </Button>
          <Button onClick={() => onSave(offset, state)} disabled={saving || expired}>
            Save sample
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}
