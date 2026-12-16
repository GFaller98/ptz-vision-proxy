import { createFileRoute, notFound } from '@tanstack/react-router';
import { z } from 'zod';

import { ApiError } from '@/api/client';
import { presetQuery } from '@/api/queries/preset';
import { NotFound } from '@/components/route-states';
import { PresetPage } from '@/features/preset-setup/preset-page';

const lightingState = z.enum(['day', 'night_color', 'night_ir']);

/**
 * Preset studio state that belongs in the URL (shareable, survives reloads):
 * view: canvas background, the live picture or the saved sample of a lighting state;
 * tool: select/move (V), add landmark (L), dead-zone brush (D);
 * tab: right rail tab; step: nudge size in px; slot: lighting state to focus (links from the dashboard).
 */
const search = z.object({
  view: z
    .union([z.literal('live'), lightingState])
    .optional()
    .catch(undefined),
  tool: z.enum(['select', 'landmark', 'deadzone']).optional().catch(undefined),
  tab: z.enum(['views', 'landmarks', 'test']).optional().catch(undefined),
  step: z.coerce
    .number()
    .pipe(z.union([z.literal(10), z.literal(40), z.literal(120)]))
    .optional()
    .catch(undefined),
  slot: lightingState.optional().catch(undefined),
});

export type PresetSearch = z.infer<typeof search>;

export const Route = createFileRoute('/_app/presets/$presetId')({
  validateSearch: search,
  loader: async ({ context, params }) => {
    try {
      await context.queryClient.ensureQueryData(presetQuery(params.presetId));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) throw notFound();
      throw error;
    }
  },
  staticData: { crumb: [{ label: 'Cameras', to: '/' }, { kind: 'preset' }] },
  notFoundComponent: () => <NotFound title="Preset not found" />,
  component: PresetRoute,
});

function PresetRoute() {
  const { presetId } = Route.useParams();
  return <PresetPage presetId={presetId} />;
}
