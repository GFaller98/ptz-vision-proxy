import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';

import { DashboardPage } from '@/features/dashboard/dashboard-page';

const search = z.object({
  /** 1: the add-camera dialog is open. */
  add: z.coerce.number().pipe(z.literal(1)).optional().catch(undefined),
  /** Driver to preselect in the add-camera dialog ("simulation" from "Try a simulated camera"). */
  driver: z.string().optional().catch(undefined),
  /** Compare dialog: preset and camera. */
  compare: z.string().optional().catch(undefined),
  camera: z.string().optional().catch(undefined),
  filter: z.enum(['all', 'attention', 'moving']).optional().catch(undefined),
});

export type DashboardSearch = z.infer<typeof search>;

export const Route = createFileRoute('/_app/')({
  validateSearch: search,
  staticData: { crumb: { label: 'Cameras' } },
  component: DashboardPage,
});
