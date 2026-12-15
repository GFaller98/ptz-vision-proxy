/**
 * The only place that calls fetch. Components never fetch; they use the query and mutation factories in
 * src/api/queries and src/api/mutations, which call these helpers.
 */

/** Any non-2xx answer. `message` is ready to show to the user. */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;

  constructor(status: number, message: string, detail?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

/** 401 from an authenticated route: the session expired. The query client redirects to /login. */
export class UnauthorizedError extends ApiError {
  constructor(message = 'Please sign in again') {
    super(401, message);
    this.name = 'UnauthorizedError';
  }
}

/** The request never got an answer (server down, network lost). */
export class NetworkError extends Error {
  constructor(message = 'Could not reach the server') {
    super(message);
    this.name = 'NetworkError';
  }
}

interface ValidationIssue {
  loc?: (string | number)[];
  msg?: string;
}

/** FastAPI puts the reason in `detail`: a string, or for 422 a list of {loc, msg}. */
export function readableDetail(detail: unknown): string {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    return (detail as ValidationIssue[])
      .map((issue) => {
        const msg = String(issue.msg ?? '').replace(/^Value error, /, '');
        const field = (issue.loc ?? []).filter((part) => part !== 'body' && part !== 'query').join('.');
        return field ? `${field}: ${msg}` : msg;
      })
      .filter(Boolean)
      .join(' · ');
  }
  return '';
}

export interface ApiFetchOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Sent as a JSON body. */
  json?: unknown;
  signal?: AbortSignal;
  /**
   * 'redirect' (default): a 401 throws UnauthorizedError, which signs the user out.
   * 'error': a 401 throws a plain ApiError (the login form uses this for a wrong password).
   */
  on401?: 'redirect' | 'error';
}

async function send(path: string, options: ApiFetchOptions, accept: string): Promise<Response> {
  const headers: Record<string, string> = { Accept: accept };
  let body: string | undefined;
  if (options.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.json);
  }
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? (options.json === undefined ? 'GET' : 'POST'),
      headers,
      body,
      credentials: 'same-origin',
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new NetworkError();
  }
  if (!response.ok) throw await toError(response, options.on401 ?? 'redirect');
  return response;
}

async function toError(response: Response, on401: 'redirect' | 'error'): Promise<ApiError> {
  let detail: unknown;
  try {
    detail = ((await response.json()) as { detail?: unknown }).detail;
  } catch {
    detail = undefined;
  }
  const message = readableDetail(detail) || `${response.status} ${response.statusText}`.trim();
  if (response.status === 401 && on401 === 'redirect') return new UnauthorizedError(message);
  return new ApiError(response.status, message, detail);
}

/** JSON request. 204 resolves to undefined. */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const response = await send(path, options, 'application/json');
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** Binary request (camera pictures). The headers carry metadata such as X-Lighting-*. */
export async function apiBlob(path: string, signal?: AbortSignal): Promise<{ blob: Blob; headers: Headers }> {
  const response = await send(path, { signal }, 'image/*');
  return { blob: await response.blob(), headers: response.headers };
}

/** Worth retrying: the network dropped or a gateway or camera timed out. Never 4xx. */
export function isRetryable(error: unknown): boolean {
  if (error instanceof NetworkError) return true;
  return error instanceof ApiError && [502, 503, 504].includes(error.status);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
