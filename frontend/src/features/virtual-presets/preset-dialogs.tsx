import { toast } from 'sonner';

import type { Preset } from '@/api/types';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { PromptDialog } from '@/components/prompt-dialog';

import { useDeletePreset, useRenamePreset } from './use-virtual-presets';

export interface PresetDialogProps {
  preset: Preset;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function RenamePresetDialog({ preset, open, onOpenChange }: PresetDialogProps) {
  const rename = useRenamePreset(preset.camera_id);
  return (
    <PromptDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Rename preset"
      description="Frigate lists the preset under this name. Update Frigate if it calls the preset by name."
      label="Preset name"
      initialValue={preset.name}
      onSubmit={async (name) => {
        if (name === preset.name) return;
        await rename.mutateAsync({ presetId: preset.id, name });
        toast.success(`Renamed to “${name}”`);
      }}
    />
  );
}

export function DeletePresetDialog({ preset, open, onOpenChange }: PresetDialogProps) {
  const remove = useDeletePreset(preset.camera_id);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete “${preset.name}”?`}
      description="The preset and its saved views are removed. Frigate no longer sees it."
      confirmLabel="Delete preset"
      destructive
      onConfirm={async () => {
        await remove.mutateAsync(preset.id);
        toast.success(`Deleted “${preset.name}”`);
      }}
    />
  );
}
