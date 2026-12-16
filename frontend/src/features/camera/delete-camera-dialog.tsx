import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';

import type { Camera } from '@/api/types';
import { ConfirmDialog } from '@/components/confirm-dialog';

import { forgetCamera, useDeleteCamera } from './use-camera-actions';

export interface DeleteCameraDialogProps {
  camera: Camera;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called right before leaving the page (the settings page uses it to skip its unsaved-changes prompt). */
  onDeleted?: () => void;
}

/** Asks for the camera's name, deletes it, goes back to the camera list. */
export function DeleteCameraDialog({ camera, open, onOpenChange, onDeleted }: DeleteCameraDialogProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const remove = useDeleteCamera(camera.id);

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${camera.name}?`}
      description="This removes the camera, its calibration, presets and saved views from this app, and stops its Frigate proxy. The camera itself is not changed."
      confirmLabel="Delete camera"
      destructive
      confirmText={camera.name}
      onConfirm={async () => {
        await remove.mutateAsync();
        onDeleted?.();
        await navigate({ to: '/' });
        forgetCamera(queryClient, camera.id);
        toast.success(`${camera.name} deleted`);
      }}
    />
  );
}
