import { CircleCheck, CircleX, Image as ImageIcon, Move } from 'lucide-react';
import type { ReactNode } from 'react';

import type { TestConnectionResult } from '@/api/types';
import { cn } from '@/lib/utils';

function Row({ icon, title, ok, message }: { icon: ReactNode; title: string; ok: boolean; message: string }) {
  return (
    <li className="flex items-start gap-2.5">
      <span className="mt-0.5 text-muted-foreground" aria-hidden>
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          {title}
          {ok ? (
            <CircleCheck className="size-4 text-success" aria-label="works" />
          ) : (
            <CircleX className="size-4 text-danger" aria-label="failed" />
          )}
        </span>
        <span className="block text-xs break-words text-muted-foreground">{message}</span>
      </span>
    </li>
  );
}

/** Camera control and picture results of the last connection test, with the preview picture. */
export function TestResult({
  result,
  error,
  stale,
}: {
  result: TestConnectionResult | undefined;
  error: string | null;
  stale: boolean;
}) {
  if (error) {
    return (
      <div
        role="alert"
        className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger-ink"
      >
        {error}
      </div>
    );
  }
  if (!result) return null;
  const preview = result.image.preview;
  return (
    <section
      aria-label="Connection test"
      className={cn(
        'flex flex-col gap-3 rounded-md border p-3 transition-opacity sm:flex-row',
        stale && 'opacity-60',
      )}
    >
      <ul className="flex min-w-0 flex-1 flex-col gap-2.5">
        <Row
          icon={<Move className="size-4" />}
          title="Camera control"
          ok={result.onvif.ok}
          message={result.onvif.message}
        />
        <Row
          icon={<ImageIcon className="size-4" />}
          title="Picture"
          ok={result.image.ok}
          message={result.image.message}
        />
        {stale ? <li className="text-xs text-muted-foreground">Changed since this test.</li> : null}
      </ul>
      {preview ? (
        <img
          src={preview}
          alt="Test frame from the camera"
          className="w-full rounded border bg-stage object-contain sm:w-48"
          width={result.image.width ?? undefined}
          height={result.image.height ?? undefined}
        />
      ) : null}
    </section>
  );
}
