import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';

import { ActivityPage } from '@/features/activity/activity-page';

const search = z.object({
  camera: z.string().optional().catch(undefined),
});

export const Route = createFileRoute('/_app/activity')({
  validateSearch: search,
  staticData: { crumb: { label: 'Activity' } },
  component: GlobalActivityRoute,
});

function GlobalActivityRoute() {
  const { camera } = Route.useSearch();
  return <ActivityPage mode="global" cameraId={camera} />;
}
