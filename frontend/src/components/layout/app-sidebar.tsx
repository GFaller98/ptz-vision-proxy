import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { History, Keyboard, Loader2, LogOut, Plus, TriangleAlert } from 'lucide-react';

import { apiFetch } from '@/api/client';
import { qk } from '@/api/keys';
import { alignmentQuery } from '@/api/queries/alignment';
import { jobQuery } from '@/api/queries/job';
import { camerasQuery } from '@/api/queries/cameras';
import { healthQuery } from '@/api/queries/session';
import type { Camera } from '@/api/types';
import { StatusDot } from '@/components/status-dot';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarRail,
  SidebarSeparator,
} from '@/components/ui/sidebar';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cameraTone } from '@/lib/tone';

import { CameraSummary } from './camera-hover-card';
import { ThemeToggle } from './theme-toggle';

function CameraMenuItem({ camera }: { camera: Camera }) {
  // Alignment comes from the cache only (enabled: false): the sidebar never starts a feature-matching run.
  const {
    data: alignment,
    isError,
    error,
    dataUpdatedAt,
  } = useQuery({ ...alignmentQuery(camera.id), enabled: false });
  // Same factory as the pollers (so the cache always has a queryFn), but this observer never fetches.
  const { data: cachedJob } = useQuery({ ...jobQuery(camera.id), enabled: false });
  const job = cachedJob ?? camera.job;
  const tone = cameraTone(camera, isError ? 'error' : alignment, job);
  const running = job?.state === 'running';
  return (
    <SidebarMenuItem>
      {/* The hover card replaces the plain tooltip: it says what the dashboard tile says, in brief. */}
      <HoverCard openDelay={350} closeDelay={120}>
        <HoverCardTrigger asChild>
          <SidebarMenuButton asChild>
            <Link
              to="/cameras/$cameraId"
              params={{ cameraId: camera.id }}
              activeProps={{ 'data-active': true }}
              activeOptions={{ exact: false }}
            >
              <span className="flex size-4 items-center justify-center">
                {running ? (
                  <Loader2 className="size-3.5 animate-spin text-info" aria-hidden />
                ) : (
                  <StatusDot tone={tone} />
                )}
              </span>
              <span className="truncate">{camera.name}</span>
            </Link>
          </SidebarMenuButton>
        </HoverCardTrigger>
        <HoverCardContent side="right" align="start" sideOffset={10} className="w-72 p-3">
          <CameraSummary
            camera={camera}
            tone={tone}
            alignment={alignment}
            alignmentError={isError ? error : null}
            alignmentAt={dataUpdatedAt}
            job={job}
          />
        </HoverCardContent>
      </HoverCard>
    </SidebarMenuItem>
  );
}

function CameraList() {
  const { data: cameras, isPending, isError } = useQuery(camerasQuery());
  if (isPending) {
    return (
      <SidebarMenu>
        {[0, 1, 2].map((i) => (
          <SidebarMenuItem key={i}>
            <SidebarMenuSkeleton showIcon />
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    );
  }
  if (isError && !cameras) {
    return (
      <p className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
        <TriangleAlert className="size-3.5 text-warning" /> Could not load cameras
      </p>
    );
  }
  if (!cameras?.length) {
    return (
      <p className="px-2 py-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
        No cameras yet
      </p>
    );
  }
  return (
    <SidebarMenu>
      {cameras.map((camera) => (
        <CameraMenuItem key={camera.id} camera={camera} />
      ))}
    </SidebarMenu>
  );
}

function VersionLine() {
  const { data: health } = useQuery(healthQuery());
  if (!health) return null;
  const build = health.version === 'dev' ? 'Development build' : `Build ${health.version}`;
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 px-2 pt-1 text-[11px] text-muted-foreground group-data-[collapsible=icon]:hidden">
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="cursor-default">PTZ Vision Proxy v{health.app_version}</span>
        </TooltipTrigger>
        <TooltipContent side="top">{build}</TooltipContent>
      </Tooltip>
      <span aria-hidden>·</span>
      <span>
        Envisioned by{' '}
        <a
          href="mailto:contato@gfaller.dev"
          className="underline-offset-2 hover:text-foreground hover:underline"
        >
          GFaller.dev
        </a>
      </span>
    </div>
  );
}

export function AppSidebar({ onShowShortcuts }: { onShowShortcuts: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const signOut = useMutation({
    mutationFn: () => apiFetch<void>('/api/auth/logout', { method: 'POST' }),
    // Stop the requests in flight, so no poll lands as a 401 after the session ends.
    onMutate: () => queryClient.cancelQueries(),
    // Only on success: after a network error the session cookie is still valid, so the user is still signed
    // in. The mutation cache shows the error.
    onSuccess: () => {
      queryClient.clear();
      queryClient.setQueryData(qk.session, { signed_in: false, username: null });
      void navigate({ to: '/login' });
    },
  });

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild tooltip="PTZ Vision Proxy">
              <Link to="/">
                <img src="/logo.svg" alt="" className="size-8 shrink-0 rounded-lg" />
                <span className="flex flex-col leading-tight">
                  <span className="font-semibold">PTZ Vision Proxy</span>
                  <span className="text-xs text-muted-foreground">Camera alignment</span>
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel asChild>
            <Link to="/" className="hover:text-sidebar-foreground">
              Cameras
            </Link>
          </SidebarGroupLabel>
          <SidebarGroupAction asChild title="Add camera">
            <Link to="/" search={{ add: 1 }}>
              <Plus />
              <span className="sr-only">Add camera</span>
            </Link>
          </SidebarGroupAction>
          <SidebarGroupContent>
            <CameraList />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild tooltip="Activity">
                  <Link to="/activity" activeProps={{ 'data-active': true }}>
                    <History />
                    <span>Activity</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <ThemeToggle />
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="Keyboard shortcuts (?)" onClick={onShowShortcuts}>
              <Keyboard />
              <span>Shortcuts</span>
              <span className="ml-auto text-xs text-muted-foreground">?</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarSeparator className="mx-0" />
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Sign out"
              onClick={() => signOut.mutate()}
              disabled={signOut.isPending}
            >
              <LogOut />
              <span>Sign out</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <VersionLine />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
