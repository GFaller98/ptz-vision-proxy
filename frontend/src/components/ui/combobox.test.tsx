import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Combobox, type ComboboxOption } from './combobox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog';
import { TooltipProvider } from './tooltip';

const options: ComboboxOption[] = [
  { value: 'tapo', label: 'Tapo (TC40, C500)', group: 'TP-Link', keywords: 'tplink tc40' },
  { value: 'a28b', label: 'A28b (XM535)', group: 'XiongMai (iCSee)', keywords: 'icsee xm535' },
  { value: 'e27', label: 'E27 bulb', group: 'Gwell (Yoosee)', keywords: 'yoosee bulb' },
  { value: 'cam', label: 'Câmera genérica', group: 'Other' },
];

function Harness({ inDialog = false }: { inDialog?: boolean }) {
  const [value, setValue] = useState<string | undefined>();
  const box = (
    <Combobox options={options} value={value} onChange={setValue} searchPlaceholder="Search models" />
  );
  return (
    <TooltipProvider>
      {inDialog ? (
        <Dialog open>
          <DialogContent>
            <DialogTitle>Add camera</DialogTitle>
            <DialogDescription>Pick a model</DialogDescription>
            {box}
          </DialogContent>
        </Dialog>
      ) : (
        box
      )}
    </TooltipProvider>
  );
}

describe('Combobox', () => {
  it('renders one group per vendor, in first-seen order', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('combobox'));
    const headings = [...document.querySelectorAll('[cmdk-group-heading]')].map((n) => n.textContent);
    expect(headings).toEqual(['TP-Link', 'XiongMai (iCSee)', 'Gwell (Yoosee)', 'Other']);
  });

  it('filters by keywords, ignoring accents', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('combobox'));
    await user.type(screen.getByPlaceholderText('Search models'), 'camera generica');
    expect(screen.getByRole('option', { name: /Câmera genérica/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Tapo/ })).not.toBeInTheDocument();
    await user.clear(screen.getByPlaceholderText('Search models'));
    await user.type(screen.getByPlaceholderText('Search models'), 'bulb');
    expect(screen.getByRole('option', { name: /E27 bulb/ })).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('combobox')).toHaveTextContent('E27 bulb');
  });

  it('keeps wheel and touch scrolling inside the list when it sits in a dialog', async () => {
    const user = userEvent.setup();
    render(<Harness inDialog />);
    await user.click(screen.getByRole('combobox'));
    const list = document.querySelector('[data-slot=command-list]');
    expect(list).not.toBeNull();
    const onDocument = vi.fn();
    document.addEventListener('wheel', onDocument);
    document.addEventListener('touchmove', onDocument);
    try {
      list?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }));
      list?.dispatchEvent(new Event('touchmove', { bubbles: true }));
      expect(onDocument).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('wheel', onDocument);
      document.removeEventListener('touchmove', onDocument);
    }
    expect(list?.className).toContain('overscroll-contain');
    expect(list?.className).toContain('min-h-0');
  });
});
