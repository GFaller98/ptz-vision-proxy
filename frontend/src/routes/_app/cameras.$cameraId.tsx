import { createFileRoute, notFound } from '@tanstack/react-router';

import { ApiError } from '@/api/client';
import { cameraQuery } from '@/api/queries/cameras';
import { NotFound } from '@/components/route-states';
import { CameraLayout } from '@/features/camera/camera-layout';

export const Route = createFileRoute('/_app/cameras/$cameraId')({
  loader: async ({ context, params }) => {
    try {
      await context.queryClient.ensureQueryData(cameraQuery(params.cameraId));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) throw notFound();
      throw error;
    }
  },
  staticData: { crumb: [{ label: 'Cameras', to: '/' }, { kind: 'camera' }] },
  notFoundComponent: () => <NotFound title="Camera not found" />,
  component: CameraRoute,
});

function CameraRoute() {
  const { cameraId } = Route.useParams();
  return <CameraLayout cameraId={cameraId} />;
}
