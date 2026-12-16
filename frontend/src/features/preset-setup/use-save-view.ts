import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { errorMessage } from '@/api/client';
import type { Capture, LightingState, PresetDetail, Reference } from '@/api/types';
import { lightingInfo } from '@/lib/lighting';
import { useLocalStorage } from '@/lib/use-local-storage';

import type { Shift } from './studio-geometry';
import { isExpiredCapture, isFullSlot, useCapture, useSaveReference } from './use-preset-mutations';

/** Below this the backend's offset estimate needs a look before the sample is stored. */
export const LOW_CONFIDENCE = 0.5;

export interface SaveView {
  /**
   * Capture the live picture and store it: in `state` when given (a row's "+"), else in the chosen target, else
   * in the lighting state the server detects. No dialog unless the position estimate is unsure.
   */
  saveView: (state?: LightingState) => Promise<PresetDetail | null>;
  /** Lighting state "Save this view" stores into; null: the detected one. */
  target: LightingState | null;
  setTarget: (state: LightingState | null) => void;
  /** The state the pending picture was meant for (its dialog starts there). */
  pendingState: LightingState | undefined;
  saving: boolean;
  /** A picture whose position estimate was not confident: waits for "Check alignment" or "Save anyway". */
  pending: Capture | null;
  /** The pending picture expired on the server (10 minutes, or a restart). */
  expired: boolean;
  alignOpen: boolean;
  setAlignOpen: (open: boolean) => void;
  savePending: (offset: Shift, state?: LightingState) => Promise<boolean>;
  discardPending: () => void;
  /** First daylight sample saved while the main sample is a night one: ask once whether to make it main. */
  promptMain: Reference | null;
  dismissPromptMain: () => void;
}

interface Options {
  preset: PresetDetail;
  target: LightingState | null;
  setTarget: (state: LightingState | null) => void;
  onLiveShift: (shift: Shift | null) => void;
  onNeedsAttention: () => void;
}

function newSample(before: PresetDetail, after: PresetDetail): Reference | null {
  const known = new Set(before.reference_list.map((r) => r.id));
  return after.reference_list.find((r) => !known.has(r.id)) ?? null;
}

export function useSaveView({ preset, target, setTarget, onLiveShift, onNeedsAttention }: Options): SaveView {
  const capture = useCapture(preset.id);
  const saveReference = useSaveReference(preset.id);
  const [pending, setPending] = useState<Capture | null>(null);
  const [pendingState, setPendingState] = useState<LightingState | undefined>(undefined);
  const [expired, setExpired] = useState(false);
  const [alignOpen, setAlignOpen] = useState(false);
  const [promptMain, setPromptMain] = useState<Reference | null>(null);
  const [mainPromptSeen, setMainPromptSeen] = useLocalStorage<boolean>(
    `ptz.studio.mainPrompt.${preset.id}`,
    false,
    (value) => (typeof value === 'boolean' ? value : undefined),
  );
  const presetRef = useRef(preset);
  useEffect(() => {
    presetRef.current = preset;
  }, [preset]);

  const afterSave = useCallback(
    (before: PresetDetail, after: PresetDetail) => {
      const added = newSample(before, after);
      if (!added) return;
      const master = after.reference_list.find((r) => r.is_master);
      const firstDay =
        added.state === 'day' &&
        master?.state !== 'day' &&
        !before.reference_list.some((r) => r.status === 'active' && r.state === 'day');
      if (firstDay && !mainPromptSeen) setPromptMain(added);
    },
    [mainPromptSeen],
  );

  const store = useCallback(
    async (shot: Capture, offset: Shift, state?: LightingState): Promise<PresetDetail | null> => {
      const before = presetRef.current;
      try {
        const after = await saveReference.mutateAsync({
          capture_id: shot.capture_id,
          offset_x: offset[0],
          offset_y: offset[1],
          state: state ?? null,
        });
        const added = newSample(before, after);
        if (shot.first) {
          const suggested = after.landmark_list.length - before.landmark_list.length;
          toast.success('Saved this view as the main sample', {
            description:
              suggested > 0
                ? `${suggested} landmarks were suggested. Drag them to adjust.`
                : 'Click a fixed detail to add a landmark.',
          });
        } else if (added?.state) {
          toast.success(`Saved to ${lightingInfo(added.state).label}`);
        }
        afterSave(before, after);
        return after;
      } catch (error) {
        if (isExpiredCapture(error)) {
          setExpired(true);
          toast.error('This picture has expired. Take a new one.');
        } else if (isFullSlot(error)) {
          toast.warning(errorMessage(error));
        } else {
          toast.error(errorMessage(error));
        }
        return null;
      }
    },
    [afterSave, saveReference],
  );

  // A ref, not state: two calls in the same render (a click and the S key) must not both capture.
  const busyRef = useRef(false);

  const saveView = useCallback(
    async (state?: LightingState): Promise<PresetDetail | null> => {
      if (busyRef.current) return null;
      busyRef.current = true;
      // A click handler passes its event here; only a lighting state counts.
      const into = (typeof state === 'string' ? state : undefined) ?? target ?? undefined;
      try {
        setExpired(false);
        setPending(null);
        let shot: Capture;
        try {
          shot = await capture.mutateAsync();
        } catch {
          return null; // the mutation cache toasts the reason
        }
        if (shot.first) {
          onLiveShift(null);
          return await store(shot, [0, 0], into);
        }
        const { estimate } = shot;
        onLiveShift([estimate.dx, estimate.dy]);
        if (estimate.ok && estimate.confidence >= LOW_CONFIDENCE) {
          return await store(shot, [estimate.dx, estimate.dy], into);
        }
        setPending(shot);
        setPendingState(into);
        onNeedsAttention();
        return null;
      } finally {
        busyRef.current = false;
      }
    },
    [capture, onLiveShift, onNeedsAttention, store, target],
  );

  const savePending = useCallback(
    async (offset: Shift, state?: LightingState) => {
      if (!pending) return false;
      const saved = await store(pending, offset, state);
      if (saved) {
        setPending(null);
        setAlignOpen(false);
        onLiveShift(offset);
      }
      return saved !== null;
    },
    [onLiveShift, pending, store],
  );

  return {
    saveView,
    target,
    setTarget,
    pendingState,
    saving: capture.isPending || saveReference.isPending,
    pending,
    expired,
    alignOpen,
    setAlignOpen,
    savePending,
    discardPending: () => {
      setPending(null);
      setExpired(false);
      setAlignOpen(false);
    },
    promptMain,
    dismissPromptMain: () => {
      setPromptMain(null);
      setMainPromptSeen(true);
    },
  };
}
