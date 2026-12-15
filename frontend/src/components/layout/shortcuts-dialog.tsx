import { Fragment } from 'react';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { comboLabel, useShortcutList, type ShortcutEntry } from '@/lib/shortcuts';

function Combo({ combo }: { combo: string }) {
  return (
    <KbdGroup>
      {comboLabel(combo).map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
    </KbdGroup>
  );
}

/** Lists the shortcuts that work on the current screen. Opened with "?" or from the sidebar. */
export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const entries = useShortcutList();
  const groups = new Map<string, ShortcutEntry[]>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.description || !entry.enabled) continue;
    const key = `${entry.group}|${entry.description}`;
    if (seen.has(key)) continue;
    seen.add(key);
    groups.set(entry.group, [...(groups.get(entry.group) ?? []), entry]);
  }
  // General first, then screens in the order they registered.
  const ordered = [...groups].sort(([a], [b]) => (a === 'General' ? -1 : b === 'General' ? 1 : 0));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            Shortcuts for this screen. They do not fire while you type in a field.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-5">
          {ordered.map(([group, list]) => (
            <section key={group}>
              <h3 className="mb-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {group}
              </h3>
              <dl className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 text-sm">
                {list.map((entry) => (
                  <Fragment key={entry.id}>
                    <dt>{entry.description}</dt>
                    <dd className="flex justify-end gap-1.5">
                      {entry.combos.map((combo, index) => (
                        <Fragment key={combo}>
                          {index > 0 ? <span className="text-xs text-muted-foreground">or</span> : null}
                          <Combo combo={combo} />
                        </Fragment>
                      ))}
                    </dd>
                  </Fragment>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
