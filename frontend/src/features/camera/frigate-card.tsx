import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Cable, Check, ChevronDown, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { errorMessage } from '@/api/client';
import { frigateConfigQuery } from '@/api/queries/cameras';
import type { Camera } from '@/api/types';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

import { copyText } from './clipboard';

function CopyButton({ text }: { text: string | undefined }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={!text}
      onClick={async () => {
        if (!text) return;
        try {
          await copyText(text);
          setCopied(true);
          toast.success('Frigate config copied');
        } catch (error) {
          toast.error(`Could not copy: ${errorMessage(error)}`);
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? 'Copied' : 'Copy YAML'}
    </Button>
  );
}

/** How Frigate reaches this camera: the proxy port and the YAML to paste into Frigate's config. */
export function FrigateCard({ camera }: { camera: Camera }) {
  const config = useQuery(frigateConfigQuery(camera.id));
  const [open, setOpen] = useState(false);
  const running = camera.enabled && camera.proxy_running;

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Cable className="size-4 text-muted-foreground" aria-hidden />
          Frigate
        </CardTitle>
        <CardAction>
          <CopyButton text={config.data?.yaml} />
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-3 px-4 text-sm">
        <div className="flex items-center gap-2">
          <span className={cn('size-2 rounded-full', running ? 'bg-success' : 'bg-danger')} aria-hidden />
          <span>
            {running ? (
              <>
                Listening on port <span className="tabular font-semibold">{camera.proxy_port}</span>
              </>
            ) : camera.enabled ? (
              <>Port {camera.proxy_port} is not open</>
            ) : (
              <>Stopped while the camera is disabled</>
            )}
          </span>
        </div>
        {camera.enabled && !camera.proxy_running ? (
          <p className="text-xs text-danger-ink">
            Another program may use this port.{' '}
            <Link
              to="/cameras/$cameraId/settings"
              params={{ cameraId: camera.id }}
              className="font-medium underline underline-offset-2"
            >
              Choose another port
            </Link>
            .
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Point this camera&apos;s <code className="font-mono">onvif</code> section in Frigate at this
            server. Manual pan and tilt pass straight through; when Frigate calls a preset, the view is
            fine-aligned.
          </p>
        )}
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="-mx-2 h-7 w-[calc(100%+1rem)] justify-between px-2 text-xs"
            >
              {open ? 'Hide config' : 'Show config'}
              <ChevronDown
                className={cn('size-3.5 transition-transform', open && 'rotate-180')}
                aria-hidden
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-2 pt-1">
            {config.data ? (
              <pre className="max-h-64 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-[11px] leading-relaxed">
                {config.data.yaml}
              </pre>
            ) : config.isError ? (
              <p className="text-xs text-destructive">Could not load the config: {config.error.message}</p>
            ) : (
              <Skeleton className="h-28 w-full" />
            )}
            <p className="text-xs text-muted-foreground">
              Use the camera&apos;s own ONVIF user and password; the proxy passes them on. With Docker,
              publish port {camera.proxy_port}. Restart Frigate after changing its config.
            </p>
          </CollapsibleContent>
        </Collapsible>
      </CardContent>
    </Card>
  );
}
