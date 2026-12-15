import { useNavigate } from '@tanstack/react-router';
import { BookmarkPlus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import type { Camera } from '@/api/types';
import { PromptDialog } from '@/components/prompt-dialog';
import { cn } from '@/lib/utils';

import { useCreateVirtualPreset } from './use-virtual-presets';

export interface SaveViewCardProps {
  camera: Camera;
  /** A job moves the camera: saving now would store a view in motion. */
  disabled?: boolean;
  className?: string;
}

/**
 * For cameras without presets of their own: saves where the camera points now as a preset, then opens its studio
 * so the exact view can be saved.
 */
export function SaveViewCard({ camera, disabled, className }: SaveViewCardProps) {
  const [open, setOpen] = useState(false);
  const create = useCreateVirtualPreset(camera.id);
  const navigate = useNavigate();
  const count = camera.presets?.length ?? 0;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        className={cn(
          'group flex min-h-40 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-foreground/25 bg-muted/30 p-4 text-center transition-colors outline-none hover:border-foreground/50 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
          className,
        )}
      >
        <span className="flex size-10 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm transition-transform group-hover:scale-105">
          <BookmarkPlus className="size-5" aria-hidden />
        </span>
        <span className="text-sm font-medium">Save current view as preset</span>
        <span className="max-w-64 text-xs text-muted-foreground">
          Point the camera with the pad or with Frigate first. The studio opens so you can save the exact
          view.
        </span>
      </button>
      <PromptDialog
        open={open}
        onOpenChange={setOpen}
        title="Save current view as preset"
        description="Frigate lists the preset under this name. Moves are open loop, so the preset is reached roughly and then fine-aligned."
        label="Preset name"
        placeholder={`View ${count + 1}`}
        submitLabel="Save and open studio"
        onSubmit={async (name) => {
          const preset = await create.mutateAsync(name);
          toast.success(`Saved “${preset.name}”. Now save its exact view.`);
          await navigate({ to: '/presets/$presetId', params: { presetId: preset.id } });
        }}
      />
    </>
  );
}
