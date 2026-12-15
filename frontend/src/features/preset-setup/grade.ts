import type { Landmark } from '@/api/types';

export type Grade = Landmark['badge'];

/** Colours and words for a landmark grade. Boxes, list rows and toasts use the same ones. */
export const GRADE: Record<Grade, { label: string; box: string; chip: string; dot: string; ink: string }> = {
  green: {
    label: 'Good',
    box: 'border-success shadow-[0_0_0_1px_rgb(0_0_0/0.45)]',
    chip: 'bg-success text-white',
    dot: 'bg-success',
    ink: 'text-success-ink',
  },
  yellow: {
    label: 'Usable',
    box: 'border-warning shadow-[0_0_0_1px_rgb(0_0_0/0.45)]',
    chip: 'bg-warning text-black',
    dot: 'bg-warning',
    ink: 'text-warning-ink',
  },
  red: {
    label: 'Not usable',
    box: 'border-danger shadow-[0_0_0_1px_rgb(0_0_0/0.45)]',
    chip: 'bg-danger text-white',
    dot: 'bg-danger',
    ink: 'text-danger-ink',
  },
};

/** Landmarks in display order with their number (1-based), stable across renders. */
export function numbered(landmarks: readonly Landmark[]): { landmark: Landmark; number: number }[] {
  return landmarks.map((landmark, index) => ({ landmark, number: index + 1 }));
}
