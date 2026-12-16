import { useCallback, useSyncExternalStore } from 'react';

const listeners = new Set<() => void>();

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/**
 * A value kept in localStorage (as JSON), shared by every component that uses the same key and synced across
 * tabs. `validate` turns stored data back into a T, or undefined when it no longer fits (old format).
 */
export function useLocalStorage<T>(
  key: string,
  fallback: T,
  validate: (value: unknown) => T | undefined = (value) => value as T,
): [T, (next: T) => void] {
  const raw = useSyncExternalStore(subscribe, () => read(key));
  let value = fallback;
  if (raw !== null) {
    try {
      value = validate(JSON.parse(raw)) ?? fallback;
    } catch {
      value = fallback;
    }
  }
  const set = useCallback(
    (next: T) => {
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // storage full or blocked: keep working without persistence
      }
      listeners.forEach((listener) => listener());
    },
    [key],
  );
  return [value, set];
}
