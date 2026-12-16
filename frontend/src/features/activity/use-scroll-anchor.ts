import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Keeps the reader's place when rows are added above it. After each change it finds the row that was at the top
 * of the screen before, measures how far it moved, and scrolls by that much. Rows carry data-anchor-id.
 *
 * Browsers have native scroll anchoring, but Safari lacks it and it interferes with this, so the list sets
 * overflow-anchor: none.
 */

interface Anchor {
  id: string;
  top: number;
}

function scrollParent(node: HTMLElement): HTMLElement | null {
  let current = node.parentElement;
  while (current) {
    const { overflowY } = window.getComputedStyle(current);
    if ((overflowY === 'auto' || overflowY === 'scroll') && current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }
  return null; // the document scrolls
}

function scrollTop(scroller: HTMLElement | null): number {
  return scroller ? scroller.scrollTop : window.scrollY;
}

function viewportTop(scroller: HTMLElement | null): number {
  return scroller ? scroller.getBoundingClientRect().top : 0;
}

function pickAnchor(root: HTMLElement, scroller: HTMLElement | null): Anchor | null {
  const top = viewportTop(scroller);
  for (const row of root.querySelectorAll<HTMLElement>('[data-anchor-id]')) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > top) return { id: row.dataset.anchorId ?? '', top: rect.top };
  }
  return null;
}

function findRow(root: HTMLElement, id: string): HTMLElement | undefined {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-anchor-id]')).find(
    (row) => row.dataset.anchorId === id,
  );
}

/** `version` changes whenever rows change (e.g. the first row's id plus the count). */
export function useScrollAnchor(rootRef: RefObject<HTMLElement | null>, version: unknown): void {
  const anchor = useRef<Anchor | null>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scroller = scrollParent(root);
    const previous = anchor.current;
    if (previous && scrollTop(scroller) > 0) {
      const row = findRow(root, previous.id);
      if (row) {
        const delta = row.getBoundingClientRect().top - previous.top;
        if (delta !== 0) {
          if (scroller) scroller.scrollTop += delta;
          else window.scrollBy(0, delta);
        }
      }
    }
    anchor.current = pickAnchor(root, scroller);
  }, [rootRef, version]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scroller = scrollParent(root);
    const target: HTMLElement | Window = scroller ?? window;
    const onScroll = () => {
      anchor.current = pickAnchor(root, scroller);
    };
    target.addEventListener('scroll', onScroll, { passive: true });
    return () => target.removeEventListener('scroll', onScroll);
  }, [rootRef]);
}
