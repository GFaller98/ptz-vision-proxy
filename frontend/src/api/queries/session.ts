import { queryOptions } from '@tanstack/react-query';

import { apiFetch } from '../client';
import { qk } from '../keys';
import type { Health, Session, UiSettings } from '../types';

/** Never 401. Set by the login page, cleared on any 401. */
export const sessionQuery = () =>
  queryOptions({
    queryKey: qk.session,
    queryFn: ({ signal }) => apiFetch<Session>('/api/auth/session', { signal }),
    staleTime: Infinity,
  });

export const healthQuery = () =>
  queryOptions({
    queryKey: qk.health,
    queryFn: ({ signal }) => apiFetch<Health>('/api/health', { signal }),
    staleTime: Infinity,
  });

/** Server switches, e.g. whether simulated cameras may be added. */
export const settingsQuery = () =>
  queryOptions({
    queryKey: qk.settings,
    queryFn: ({ signal }) => apiFetch<UiSettings>('/api/settings', { signal }),
    staleTime: Infinity,
  });
