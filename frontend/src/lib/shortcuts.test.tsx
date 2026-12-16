import { fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { comboLabel, matchesCombo, resetShortcutsForTests, useShortcut } from './shortcuts';

function Shortcut({ combo, onKey }: { combo: string; onKey: () => void }) {
  useShortcut(combo, onKey, { description: 'test' });
  return <input aria-label="field" />;
}

describe('shortcuts', () => {
  afterEach(() => resetShortcutsForTests());

  it('matches letters, symbols and modifiers', () => {
    expect(matchesCombo(new KeyboardEvent('keydown', { key: 'l' }), 'l')).toBe(true);
    expect(matchesCombo(new KeyboardEvent('keydown', { key: 'L', shiftKey: true }), 'l')).toBe(false);
    expect(matchesCombo(new KeyboardEvent('keydown', { key: '?', shiftKey: true }), '?')).toBe(true);
    expect(matchesCombo(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }), 'mod+b')).toBe(true);
    expect(comboLabel('escape')).toEqual(['Esc']);
  });

  it('fires on the page but not while typing in a field', () => {
    const onKey = vi.fn();
    const { getByLabelText } = render(<Shortcut combo="l" onKey={onKey} />);
    fireEvent.keyDown(document.body, { key: 'l' });
    expect(onKey).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(getByLabelText('field'), { key: 'l' });
    expect(onKey).toHaveBeenCalledTimes(1);
  });

  it('gives the most recent registration priority', () => {
    const shell = vi.fn();
    const page = vi.fn();
    render(
      <>
        <Shortcut combo="escape" onKey={shell} />
        <Shortcut combo="escape" onKey={page} />
      </>,
    );
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(page).toHaveBeenCalledTimes(1);
    expect(shell).not.toHaveBeenCalled();
  });

  it('stays quiet while a dialog or menu is open', () => {
    const onKey = vi.fn();
    const { rerender } = render(
      <>
        <Shortcut combo="s" onKey={onKey} />
        <div role="dialog" data-state="open">
          <button type="button">Inside</button>
        </div>
      </>,
    );
    fireEvent.keyDown(document.body, { key: 's' });
    expect(onKey).not.toHaveBeenCalled();
    rerender(<Shortcut combo="s" onKey={onKey} />);
    fireEvent.keyDown(document.body, { key: 's' });
    expect(onKey).toHaveBeenCalledTimes(1);
  });
});
