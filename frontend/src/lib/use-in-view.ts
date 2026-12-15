import { useCallback, useState } from 'react';

/**
 * Whether an element is on screen (or within rootMargin of it). Returns a callback ref.
 * Off-screen camera tiles use it to pause their picture and alignment polling.
 * Without IntersectionObserver (old browsers, tests) everything counts as visible.
 */
export function useInView<T extends Element>({
  rootMargin = '200px',
  initial = true,
}: { rootMargin?: string; initial?: boolean } = {}): [(node: T | null) => void, boolean] {
  const [inView, setInView] = useState(initial);
  const ref = useCallback(
    (node: T | null) => {
      if (!node || typeof IntersectionObserver === 'undefined') return;
      const observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          if (entry) setInView(entry.isIntersecting);
        },
        { rootMargin },
      );
      observer.observe(node);
      return () => observer.disconnect();
    },
    [rootMargin],
  );
  return [ref, inView];
}
