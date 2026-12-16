import { useQuery } from '@tanstack/react-query';
import { Link, useMatches } from '@tanstack/react-router';
import { Fragment, type ReactNode } from 'react';

import { camerasQuery } from '@/api/queries/cameras';
import { presetQuery } from '@/api/queries/preset';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * What a route shows in the breadcrumbs, set as `staticData: { crumb }` on the route.
 * 'camera' and 'preset' resolve names from the cache, so a rename shows at once.
 */
export type Crumb = { label: string; to?: string } | { kind: 'camera' } | { kind: 'preset' };

interface Item {
  key: string;
  label: ReactNode;
  to?: string;
  params?: Record<string, string>;
}

function CameraName({ cameraId }: { cameraId: string }) {
  const { data: name, isPending } = useQuery({
    ...camerasQuery(),
    select: (list) => list.find((camera) => camera.id === cameraId)?.name ?? null,
  });
  if (isPending) return <Skeleton className="h-4 w-20" />;
  return name ?? 'Unknown camera';
}

function PresetCrumbs({ presetId }: { presetId: string }) {
  const { data } = useQuery({
    ...presetQuery(presetId),
    select: (preset) => ({ camera: preset.camera, name: preset.name }),
  });
  if (!data) return <Skeleton className="h-4 w-32" />;
  return (
    <>
      <BreadcrumbItem>
        <BreadcrumbLink asChild>
          <Link to="/cameras/$cameraId" params={{ cameraId: data.camera.id }}>
            {data.camera.name}
          </Link>
        </BreadcrumbLink>
      </BreadcrumbItem>
      <BreadcrumbSeparator />
      <BreadcrumbItem>
        <BreadcrumbPage>{data.name}</BreadcrumbPage>
      </BreadcrumbItem>
    </>
  );
}

export function Breadcrumbs() {
  const matches = useMatches();
  const items: (Item | { key: string; preset: string })[] = [];
  for (const match of matches) {
    const spec = match.staticData?.crumb;
    if (!spec) continue;
    const params = match.params as Record<string, string>;
    for (const crumb of Array.isArray(spec) ? spec : [spec]) {
      if ('label' in crumb)
        items.push({ key: `${match.id}:${crumb.label}`, label: crumb.label, to: crumb.to });
      else if (crumb.kind === 'camera' && params.cameraId) {
        items.push({
          key: match.id,
          label: <CameraName cameraId={params.cameraId} />,
          to: '/cameras/$cameraId',
          params: { cameraId: params.cameraId },
        });
      } else if (crumb.kind === 'preset' && params.presetId) {
        items.push({ key: match.id, preset: params.presetId });
      }
    }
  }

  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        {items.map((item, index) => {
          const last = index === items.length - 1;
          return (
            <Fragment key={item.key}>
              {index > 0 ? <BreadcrumbSeparator /> : null}
              {'preset' in item ? (
                <PresetCrumbs presetId={item.preset} />
              ) : (
                <BreadcrumbItem className="min-w-0">
                  {last || !item.to ? (
                    <BreadcrumbPage className="truncate">{item.label}</BreadcrumbPage>
                  ) : (
                    <BreadcrumbLink asChild>
                      <Link to={item.to} params={item.params} className="truncate">
                        {item.label}
                      </Link>
                    </BreadcrumbLink>
                  )}
                </BreadcrumbItem>
              )}
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
