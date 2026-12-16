import { createFileRoute } from '@tanstack/react-router';

import { SettingsPage } from '@/features/settings/settings-page';

export const Route = createFileRoute('/_app/cameras/$cameraId/settings')({
  staticData: { crumb: { label: 'Settings' } },
  component: SettingsRoute,
});

function SettingsRoute() {
  const { cameraId } = Route.useParams();
  return <SettingsPage cameraId={cameraId} />;
}
