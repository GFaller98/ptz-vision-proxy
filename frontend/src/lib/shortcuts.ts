import { useEffect, useId, useRef, useSyncExternalStore } from 'react';

/**
 * Keyboard shortcuts. Components register with useShortcut; one window listener dispatches, and the "?"
 * dialog lists everything registered right now, so the list always matches the screen.
 *
 * Combos: "?", "l", "escape", "arrowup", "mod+b" (Ctrl, or Cmd on macOS), "shift+s", "alt+x".
 * Typing in a text field never triggers a shortcut unless allowInInputs is set, and nothing fires while a
 * dialog, menu, popover or list is open.
 * The most recently registered handler for a combo wins (a page's Esc beats the shell's).
 */
export interface ShortcutOptions {
  /** Shown in the shortcuts dialog. Entries without one are hidden there. */
  description?: string;
  /** Section in the shortcuts dialog, e.g. "General", "Studio". */
  group?: string;
  enabled?: boolean;
  allowInInputs?: boolean;
  /** Default true. */
  preventDefault?: boolean;
}

export interface ShortcutEntry {
  id: string;
  combos: string[];
  description?: string;
  group: string;
  /** null: listed in the dialog only (the component handles the keys itself, e.g. arrows on a focused canvas). */
  handler: ((event: KeyboardEvent) => void) | null;
  enabled: boolean;
  allowInInputs: boolean;
  preventDefault: boolean;
}

let entries: ShortcutEntry[] = [];
const listeners = new Set<() => void>();
let listening = false;

function emit(): void {
  listeners.forEach((listener) => listener());
}

interface ParsedCombo {
  key: string;
  mod: boolean;
  shift: boolean;
  alt: boolean;
}

export function parseCombo(combo: string): ParsedCombo {
  const parts = combo.toLowerCase().split('+');
  // "shift++" style is not supported; "+" itself is written "plus".
  const key = parts.pop() ?? '';
  return {
    key: key === 'plus' ? '+' : key === 'space' ? ' ' : key,
    mod: parts.includes('mod'),
    shift: parts.includes('shift'),
    alt: parts.includes('alt'),
  };
}

export function matchesCombo(event: KeyboardEvent, combo: string): boolean {
  const parsed = parseCombo(combo);
  const key = event.key.toLowerCase();
  if (key !== parsed.key) return false;
  if ((event.ctrlKey || event.metaKey) !== parsed.mod) return false;
  if (event.altKey !== parsed.alt) return false;
  // Symbols such as "?" need Shift on most layouts, so Shift only matters for letters, digits and named keys.
  const symbol = parsed.key.length === 1 && !/[a-z0-9 ]/.test(parsed.key);
  if (!symbol && event.shiftKey !== parsed.shift) return false;
  return true;
}

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = (target as HTMLInputElement).type;
  return !['checkbox', 'radio', 'button', 'submit', 'range', 'color'].includes(type);
}

/** Open dialogs, menus, popovers and lists own the keyboard: page shortcuts must not act behind them. */
const LAYER_SELECTOR = '[role=dialog],[role=alertdialog],[role=menu],[role=listbox]';

function overlayOpen(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest(LAYER_SELECTOR)) return true;
  if (typeof document === 'undefined') return false;
  return (
    document.querySelector(
      LAYER_SELECTOR.split(',')
        .map((selector) => `${selector}[data-state=open]`)
        .join(','),
    ) !== null
  );
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing) return;
  if (overlayOpen(event.target)) return;
  const typing = isTyping(event.target);
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (!entry?.handler || !entry.enabled) continue;
    if (typing && !entry.allowInInputs) continue;
    if (!entry.combos.some((combo) => matchesCombo(event, combo))) continue;
    if (entry.preventDefault) event.preventDefault();
    entry.handler(event);
    return;
  }
}

function ensureListener(): void {
  if (listening || typeof window === 'undefined') return;
  window.addEventListener('keydown', onKeyDown);
  listening = true;
}

function upsert(entry: ShortcutEntry): void {
  const index = entries.findIndex((e) => e.id === entry.id);
  entries = index >= 0 ? entries.map((e, i) => (i === index ? entry : e)) : [...entries, entry];
  emit();
}

function remove(id: string): void {
  entries = entries.filter((e) => e.id !== id);
  emit();
}

export function useShortcut(
  combo: string | string[],
  handler: ((event: KeyboardEvent) => void) | null,
  options: ShortcutOptions = {},
): void {
  const id = useId();
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  const combos = Array.isArray(combo) ? combo : [combo];
  const comboKey = combos.join('|');
  const {
    description,
    group = 'General',
    enabled = true,
    allowInInputs = false,
    preventDefault = true,
  } = options;
  const hasHandler = handler !== null;

  useEffect(() => {
    ensureListener();
    upsert({
      id,
      combos: comboKey.split('|'),
      description,
      group,
      handler: hasHandler ? (event) => handlerRef.current?.(event) : null,
      enabled,
      allowInInputs,
      preventDefault,
    });
  }, [id, comboKey, description, group, enabled, allowInInputs, preventDefault, hasHandler]);

  useEffect(() => () => remove(id), [id]);
}

/** Everything registered now, for the shortcuts dialog. */
export function useShortcutList(): ShortcutEntry[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => entries,
  );
}

const IS_MAC =
  typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

const KEY_NAMES: Record<string, string> = {
  escape: 'Esc',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  arrows: '← ↑ → ↓',
  enter: 'Enter',
  delete: 'Delete',
  backspace: 'Backspace',
  ' ': 'Space',
  '+': '+',
};

/** "mod+b" -> ["Ctrl", "B"] (["⌘", "B"] on macOS), for <Kbd> rendering. */
export function comboLabel(combo: string): string[] {
  const parsed = parseCombo(combo);
  const keys: string[] = [];
  if (parsed.mod) keys.push(IS_MAC ? '⌘' : 'Ctrl');
  if (parsed.alt) keys.push(IS_MAC ? '⌥' : 'Alt');
  if (parsed.shift) keys.push('Shift');
  keys.push(KEY_NAMES[parsed.key] ?? (parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key));
  return keys;
}

/** Test helper: forget every registration. */
export function resetShortcutsForTests(): void {
  entries = [];
  emit();
}
