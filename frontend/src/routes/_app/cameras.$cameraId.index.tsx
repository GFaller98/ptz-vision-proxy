import { createFileRoute } from '@tanstack/react-router';

import { OverviewPage } from '@/features/camera/overview-page';

export const Route = createFileRoute('/_app/cameras/$cameraId/')({
  component: OverviewRoute,
});

function OverviewRoute() {
  const { cameraId } = Route.useParams();
  return <OverviewPage cameraId={cameraId} />;
}
