import { createFileRoute } from '@tanstack/react-router';

import { ActivityPage } from '@/features/activity/activity-page';

export const Route = createFileRoute('/_app/cameras/$cameraId/activity')({
  staticData: { crumb: { label: 'Activity' } },
  component: CameraActivityRoute,
});

function CameraActivityRoute() {
  const { cameraId } = Route.useParams();
  return <ActivityPage mode="camera" cameraId={cameraId} />;
}
