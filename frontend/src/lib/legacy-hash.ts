/**
 * The server-rendered UI used hash routes. Old bookmarks such as /#/camera/<id> map to the new paths.
 * Returns the new path, or null when the URL has no legacy hash.
 */
export function legacyHashTarget(hash: string): string | null {
  const route = hash.replace(/^#/, '');
  if (!route.startsWith('/')) return null;
  let match = /^\/camera\/([^/?#]+)\/?$/.exec(route);
  if (match?.[1]) return `/cameras/${match[1]}`;
  match = /^\/preset\/([^/?#]+)\/?$/.exec(route);
  if (match?.[1]) return `/presets/${match[1]}`;
  if (route === '/add') return '/?add=1';
  if (route === '/' || route === '') return '/';
  return null;
}

/** Rewrite the address bar before the router reads it. */
export function rewriteLegacyHash(
  location: Location = window.location,
  history: History = window.history,
): void {
  const target = legacyHashTarget(location.hash);
  if (target !== null) history.replaceState(history.state, '', target);
}
