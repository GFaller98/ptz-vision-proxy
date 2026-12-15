import { useForm, useStore } from '@tanstack/react-form';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { ChevronDown, Loader2, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { toast } from 'sonner';

import { ApiError, apiFetch } from '@/api/client';
import { cameraQuery } from '@/api/queries/cameras';
import type { Camera, CameraUpdate, CameraUpdateResult } from '@/api/types';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { NumberInput, type NumberInputMode } from '@/components/ui/number-input';
import { PasswordInput } from '@/components/ui/password-input';
import { Switch } from '@/components/ui/switch';
import { DeleteCameraDialog } from '@/features/camera/delete-camera-dialog';
import { isSimulated } from '@/features/camera/preset-status';
import { storeCamera } from '@/features/camera/use-camera-actions';
import { cn } from '@/lib/utils';

import {
  buildPatch,
  formFieldFor,
  isChanged,
  makeSettingsSchema,
  valuesFromCamera,
  type SettingsField,
} from './settings-model';

type ServerErrors = Partial<Record<SettingsField, string>>;

/** FastAPI 422 details and 409 conflicts, as messages per form field. */
function serverErrors(error: unknown): ServerErrors | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 409) {
    return { name: error.message, proxy_port: error.message };
  }
  if (error.status !== 422 || !Array.isArray(error.detail)) return null;
  const errors: ServerErrors = {};
  for (const issue of error.detail as { loc?: (string | number)[]; msg?: string }[]) {
    const last = issue.loc?.at(-1);
    const field = typeof last === 'string' ? formFieldFor(last) : null;
    if (field) errors[field] = String(issue.msg ?? '').replace(/^Value error, /, '');
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

function Section({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Card className={cn('gap-5', className)}>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="grid gap-5">{children}</CardContent>
    </Card>
  );
}

function ChangedMark({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <span className="ml-1.5 inline-flex items-center gap-1 text-[11px] font-normal text-info-ink">
      <span className="size-1.5 rounded-full bg-info" aria-hidden />
      Changed
    </span>
  );
}

/** Camera settings: alignment, Frigate taps, connection. One Save for the page; only changed fields are sent. */
export function SettingsPage({ cameraId }: { cameraId: string }) {
  const { data: camera } = useSuspenseQuery(cameraQuery(cameraId));
  return <SettingsForm key={cameraId} camera={camera} />;
}

function SettingsForm({ camera }: { camera: Camera }) {
  const queryClient = useQueryClient();
  const simulated = isSimulated(camera);
  const baseline = useMemo(() => valuesFromCamera(camera), [camera]);
  const schema = useMemo(() => makeSettingsSchema(simulated), [simulated]);
  const [errors, setErrors] = useState<ServerErrors>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const leaving = useRef(false);

  const save = useMutation({
    mutationKey: ['cameras', camera.id, 'update'],
    mutationFn: (patch: CameraUpdate) =>
      apiFetch<CameraUpdateResult>(`/api/cameras/${encodeURIComponent(camera.id)}`, {
        method: 'PATCH',
        json: patch,
      }),
    meta: { silent: true },
    // The variables can hold a new camera password: do not keep them in the mutation cache.
    gcTime: 0,
  });

  const form = useForm({
    defaultValues: baseline,
    validators: { onChange: schema, onSubmit: schema },
    onSubmit: async ({ value }) => {
      const patch = buildPatch(value, baseline, simulated);
      if (Object.keys(patch).length === 0) return;
      try {
        const result = await save.mutateAsync(patch);
        storeCamera(queryClient, result.camera);
        void queryClient.invalidateQueries({ queryKey: ['cameras'] });
        result.warnings.forEach((warning) => toast.warning(warning, { duration: 9000 }));
        // No toast: it would cover the save bar, which now says "All changes saved".
        setErrors({});
        form.reset(valuesFromCamera(result.camera));
      } catch (error) {
        const mapped = serverErrors(error);
        if (mapped) {
          setErrors(mapped);
          toast.error('Some settings were not accepted. Check the highlighted fields.');
        } else {
          toast.error(error instanceof Error ? error.message : String(error));
        }
      }
    },
  });

  const values = useStore(form.store, (state) => state.values);
  const changedCount = Object.keys(buildPatch(values, baseline, simulated)).length;
  const dirty = changedCount > 0;
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  });

  // The camera changed on the server (another tab, Use recommended) and nothing is being edited: show it.
  useEffect(() => {
    if (!dirtyRef.current) form.reset(baseline);
  }, [baseline, form]);

  const blocker = useBlocker({
    shouldBlockFn: () => dirtyRef.current && !leaving.current,
    enableBeforeUnload: () => dirtyRef.current && !leaving.current,
    withResolver: true,
  });

  const changed = (field: SettingsField) => isChanged(field, values, baseline);

  const numberField = (
    name: SettingsField,
    label: string,
    options: { mode: NumberInputMode; min: number; max: number; step?: number; hint?: ReactNode },
  ) => (
    <form.Field
      name={name}
      listeners={{
        onChange: () => setErrors((prev) => (prev[name] ? { ...prev, [name]: undefined } : prev)),
      }}
    >
      {(field) => {
        const server = errors[name];
        const invalid = Boolean(server) || (field.state.meta.isTouched && !field.state.meta.isValid);
        return (
          <Field data-invalid={invalid || undefined}>
            <FieldLabel htmlFor={`settings-${name}`}>
              {label}
              <ChangedMark show={changed(name)} />
            </FieldLabel>
            <NumberInput
              id={`settings-${name}`}
              name={name}
              mode={options.mode}
              min={options.min}
              max={options.max}
              step={options.step}
              value={field.state.value as number | null}
              onChange={(next) => field.handleChange(next as never)}
              onBlur={field.handleBlur}
              aria-invalid={invalid || undefined}
            />
            {/* The field snaps out-of-range values to the nearest limit, so the limits are always shown. */}
            <FieldDescription>
              {options.hint} {`Allowed: ${options.min} to ${options.max}.`}
            </FieldDescription>
            {server ? (
              <FieldError>{server}</FieldError>
            ) : invalid ? (
              <FieldError errors={field.state.meta.errors as { message?: string }[]} />
            ) : null}
          </Field>
        );
      }}
    </form.Field>
  );

  const textField = (
    name: SettingsField,
    label: string,
    options: { hint?: ReactNode; placeholder?: string; secret?: boolean; autoComplete?: string } = {},
  ) => (
    <form.Field
      name={name}
      listeners={{
        onChange: () => setErrors((prev) => (prev[name] ? { ...prev, [name]: undefined } : prev)),
      }}
    >
      {(field) => {
        const server = errors[name];
        const invalid = Boolean(server) || (field.state.meta.isTouched && !field.state.meta.isValid);
        const props = {
          id: `settings-${name}`,
          name,
          value: field.state.value as string,
          onChange: (event: ChangeEvent<HTMLInputElement>) => field.handleChange(event.target.value as never),
          onBlur: field.handleBlur,
          placeholder: options.placeholder,
          autoComplete: options.autoComplete ?? 'off',
          spellCheck: false,
          'aria-invalid': invalid || undefined,
        };
        return (
          <Field data-invalid={invalid || undefined}>
            <FieldLabel htmlFor={`settings-${name}`}>
              {label}
              <ChangedMark show={changed(name)} />
            </FieldLabel>
            {options.secret ? <PasswordInput {...props} /> : <Input {...props} />}
            {options.hint ? <FieldDescription>{options.hint}</FieldDescription> : null}
            {server ? (
              <FieldError>{server}</FieldError>
            ) : invalid ? (
              <FieldError errors={field.state.meta.errors as { message?: string }[]} />
            ) : null}
          </Field>
        );
      }}
    </form.Field>
  );

  const switchField = (name: 'nudge_enabled' | 'enabled', label: string, hint: ReactNode) => (
    <form.Field name={name}>
      {(field) => (
        <Field orientation="horizontal" className="items-start justify-between gap-6">
          <div className="grid gap-1">
            <FieldLabel htmlFor={`settings-${name}`}>
              {label}
              <ChangedMark show={changed(name)} />
            </FieldLabel>
            <FieldDescription>{hint}</FieldDescription>
          </div>
          <Switch
            id={`settings-${name}`}
            checked={field.state.value}
            onCheckedChange={(checked) => field.handleChange(checked)}
          />
        </Field>
      )}
    </form.Field>
  );

  return (
    <form
      noValidate
      className="mx-auto grid w-full max-w-3xl gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <Section title="Alignment" description="How close is close enough, and how far a correction may go.">
        <div className="grid gap-5 sm:grid-cols-2">
          {numberField('tolerance_px', 'Tolerance', {
            mode: 'pixels',
            min: 1,
            max: 50,
            step: 0.5,
            hint: camera.calibration
              ? `Stop correcting this close to the saved spot. Calibration recommends ${camera.calibration.recommended_tolerance_px} px.`
              : 'Stop correcting this close to the saved spot.',
          })}
          {numberField('max_offset_pct', 'Safety limit', {
            mode: 'percentage',
            min: 2,
            max: 40,
            hint: 'Never correct further than this share of the picture width.',
          })}
        </div>
        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground">
              <ChevronDown className={cn('transition-transform', advancedOpen && 'rotate-180')} aria-hidden />
              Advanced
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="grid gap-5 pt-3 sm:grid-cols-2">
            {numberField('max_iterations', 'Max corrections', {
              mode: 'integer',
              min: 1,
              max: 20,
              hint: 'Correction steps per alignment before giving up.',
            })}
            {numberField('step_gain', 'Step gain', {
              mode: 'decimal',
              min: 0.2,
              max: 1,
              step: 0.05,
              hint: 'Share of the remaining error corrected per step.',
            })}
            {numberField('settle_min_seconds', 'Settle: minimum wait', {
              mode: 'seconds',
              min: 0,
              max: 10,
              hint: 'Wait at least this long after a move before looking.',
            })}
            {numberField('settle_timeout_seconds', 'Settle: give up after', {
              mode: 'seconds',
              min: 1,
              max: 60,
              step: 0.5,
              hint: 'Stop waiting for the picture to settle after this long.',
            })}
          </CollapsibleContent>
        </Collapsible>
      </Section>

      <Section
        title="Manual control from Frigate"
        description="Quick taps on Frigate's arrows can move a consistent distance instead of a random one."
      >
        {switchField(
          'nudge_enabled',
          'Make quick taps move a consistent amount',
          'Holding an arrow still moves the camera normally.',
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          {numberField('nudge_px', 'Tap step', {
            mode: 'pixels',
            min: 5,
            max: 400,
            hint: 'How far one tap moves the picture.',
          })}
          {numberField('tap_window_ms', 'Tap window', {
            mode: 'milliseconds',
            min: 80,
            max: 1000,
            hint: 'Shorter presses count as a tap.',
          })}
        </div>
      </Section>

      <Section title="Camera" description="Name, Frigate proxy port and how this app reaches the camera.">
        <div className="grid gap-5 sm:grid-cols-2">
          {textField('name', 'Name')}
          {numberField('proxy_port', 'Frigate proxy port', {
            mode: 'port',
            min: 1024,
            max: 65535,
            hint: 'Frigate connects here. Publish it in Docker (the example compose file publishes 2000 to 2009).',
          })}
        </div>
        {switchField(
          'enabled',
          'Enabled',
          'Off stops the Frigate proxy and every correction for this camera.',
        )}
        {simulated ? null : (
          <div className="grid gap-5 border-t pt-5 sm:grid-cols-2">
            {textField('onvif_host', 'Camera address', { placeholder: '192.0.2.10' })}
            {numberField('onvif_port', 'ONVIF port', { mode: 'port', min: 1, max: 65535 })}
            {textField('onvif_username', 'Username', { autoComplete: 'off' })}
            {textField('onvif_password', 'New password', {
              secret: true,
              placeholder: 'Leave empty to keep',
              autoComplete: 'new-password',
            })}
            <div className="sm:col-span-2">
              {textField('stream_url', 'New RTSP URL', {
                placeholder: camera.stream_url || 'rtsp://…',
                hint: camera.stream_url
                  ? `Now: ${camera.stream_url}. Leave empty to keep it.`
                  : 'No stream URL saved.',
              })}
            </div>
            <div className="sm:col-span-2">
              {textField('snapshot_url', 'New snapshot URL', {
                placeholder: camera.snapshot_url || 'http://…',
                hint: camera.snapshot_url
                  ? `Now: ${camera.snapshot_url}. Leave empty to keep it.`
                  : 'Optional. A go2rtc frame.jpeg URL gives faster pictures than RTSP.',
              })}
            </div>
          </div>
        )}
      </Section>

      <Card className="gap-4 border-destructive/30">
        <CardHeader>
          <CardTitle className="text-base">Danger zone</CardTitle>
          <CardDescription>
            Deleting removes the camera, its calibration, presets and saved views from this app. The camera
            itself is not changed.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            type="button"
            variant="outline"
            className="text-destructive"
            onClick={() => setDeleting(true)}
          >
            <Trash2 />
            Delete camera…
          </Button>
        </CardContent>
      </Card>

      <div
        className={cn(
          'sticky bottom-0 z-10 -mx-4 flex items-center justify-between gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur md:-mx-6 md:px-6',
          dirty && 'shadow-[0_-4px_12px_-6px_rgb(0_0_0/0.15)]',
        )}
      >
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {dirty ? (
            <span className="inline-flex items-center gap-2 text-foreground">
              <span className="size-2 rounded-full bg-info" aria-hidden />
              {changedCount === 1 ? '1 unsaved change' : `${changedCount} unsaved changes`}
            </span>
          ) : (
            'All changes saved'
          )}
        </p>
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(submitting) => (
            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={!dirty || submitting}
                onClick={() => {
                  setErrors({});
                  form.reset(baseline);
                }}
              >
                Discard
              </Button>
              <Button type="submit" disabled={!dirty || submitting}>
                {submitting ? <Loader2 className="animate-spin" /> : null}
                Save changes
              </Button>
            </div>
          )}
        </form.Subscribe>
      </div>

      <ConfirmDialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open && !leaving.current) blocker.reset?.();
        }}
        title="Leave without saving?"
        description="Your changes to the camera settings are lost."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          leaving.current = true;
          blocker.proceed?.();
        }}
      />
      <DeleteCameraDialog
        camera={camera}
        open={deleting}
        onOpenChange={setDeleting}
        onDeleted={() => {
          leaving.current = true;
        }}
      />
    </form>
  );
}
