import { queryOptions } from '@tanstack/react-query';

import { apiFetch } from '../client';
import { qk } from '../keys';
import type { Catalog, Driver } from '../types';

/** Driver behaviour: capabilities, default ports. Includes the simulator only when the server allows it. */
export const driversQuery = () =>
  queryOptions({
    queryKey: qk.drivers,
    queryFn: ({ signal }) => apiFetch<Driver[]>('/api/drivers', { signal }),
    staleTime: Infinity,
  });

/** Camera models: identification and setup text, grouped by vendor. */
export const catalogQuery = () =>
  queryOptions({
    queryKey: qk.catalog,
    queryFn: ({ signal }) => apiFetch<Catalog>('/api/catalog', { signal }),
    staleTime: Infinity,
  });
