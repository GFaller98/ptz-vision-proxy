import { useLocalStorage } from '@/lib/use-local-storage';

/** Pan and tilt step sizes, in picture pixels. */
export const STEPS = [
  { id: 'fine', label: 'Fine', short: 'S', px: 10 },
  { id: 'medium', label: 'Medium', short: 'M', px: 40 },
  { id: 'large', label: 'Large', short: 'L', px: 120 },
] as const;
export type StepId = (typeof STEPS)[number]['id'];

const isStep = (value: unknown): StepId | undefined =>
  STEPS.some((step) => step.id === value) ? (value as StepId) : undefined;

/** Step size shared by the camera page and the studio, remembered across visits. */
export function useNudgeStep(): [StepId, (step: StepId) => void, number] {
  const [step, setStep] = useLocalStorage<StepId>('ptz.nudgeStep', 'medium', isStep);
  const px = STEPS.find((s) => s.id === step)?.px ?? 40;
  return [step, setStep, px];
}
