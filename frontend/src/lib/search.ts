/** Lowercase, trim and strip accents (é -> e, ç -> c), so "camera" finds "Câmera". */
export function normalizeSearchText(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Every whitespace-separated query token must appear somewhere in the haystack. */
export function matchesSearch(haystack: string, query: string): boolean {
  const tokens = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const target = normalizeSearchText(haystack);
  return tokens.every((token) => target.includes(token));
}
