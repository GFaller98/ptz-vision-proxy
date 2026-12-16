import { Outlet } from '@tanstack/react-router';
import { useState } from 'react';

import { JobWatchers } from '@/components/job/job-watchers';
import { SidebarInset, SidebarProvider, useSidebar } from '@/components/ui/sidebar';
import { useShortcut } from '@/lib/shortcuts';

import { AppSidebar } from './app-sidebar';
import { ShortcutsDialog } from './shortcuts-dialog';
import { TopBar } from './top-bar';

function readSidebarCookie(): boolean {
  if (typeof document === 'undefined') return true;
  return !document.cookie.split('; ').includes('sidebar_state=false');
}

function ShellShortcuts({ onShowShortcuts }: { onShowShortcuts: () => void }) {
  const { toggleSidebar } = useSidebar();
  useShortcut('?', onShowShortcuts, { description: 'Show keyboard shortcuts' });
  useShortcut('mod+b', toggleSidebar, { description: 'Show or hide the sidebar' });
  return null;
}

/**
 * Signed-in layout: sidebar (cameras, activity, theme, sign out), top bar (breadcrumbs, running jobs) and the
 * page. The page area (#main) is a flex column with min-h-0, so a full-height page (the studio) can fill it.
 */
export function AppShell() {
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  return (
    <SidebarProvider defaultOpen={readSidebarCookie()}>
      <AppSidebar onShowShortcuts={() => setShortcutsOpen(true)} />
      <SidebarInset className="min-w-0">
        <TopBar />
        <div id="main" className="flex min-h-0 flex-1 flex-col">
          <Outlet />
        </div>
      </SidebarInset>
      <ShellShortcuts onShowShortcuts={() => setShortcutsOpen(true)} />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <JobWatchers />
    </SidebarProvider>
  );
}
