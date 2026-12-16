import { queryOptions } from '@tanstack/react-query';

import { apiFetch } from '../client';
import { qk } from '../keys';
import type { PresetDetail } from '../types';

/** A preset with its saved views and landmarks. Mutations return this shape; store it with setQueryData. */
export const presetQuery = (presetId: string) =>
  queryOptions({
    queryKey: qk.preset(presetId),
    queryFn: ({ signal }) =>
      apiFetch<PresetDetail>(`/api/presets/${encodeURIComponent(presetId)}`, { signal }),
  });
