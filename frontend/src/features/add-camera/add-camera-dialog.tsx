import { useForm, useStore, type AnyFieldApi } from '@tanstack/react-form';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  AlertCircle,
  ChevronDown,
  FlaskConical,
  Info,
  KeyRound,
  Loader2,
  Radar,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';

import { ApiError, errorMessage } from '@/api/client';
import { camerasQuery } from '@/api/queries/cameras';
import { catalogQuery, driversQuery } from '@/api/queries/drivers';
import { settingsQuery } from '@/api/queries/session';
import type { Catalog, DetectCandidate, DetectResult, Driver } from '@/api/types';
import { ErrorState } from '@/components/error-state';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

import { StatusBadge } from './badges';
import {
  catalogStreamUrl,
  connectionKey,
  defaultPort,
  defaultStreamUrl,
  fieldForLoc,
  firstFreePort,
  go2rtcFrameUrl,
  hasUserinfo,
  initialForm,
  makeCameraSchema,
  needsConnection,
  readsRtspDirectly,
  recommendedStreamId,
  resolveChoice,
  streamOptions,
  toCameraCreate,
  toCameraTest,
  type CameraField,
} from './camera-form';
import { DetectProgress, DetectResults } from './detect-results';
import { buildModelOptions } from './model-options';
import { TestResult } from './test-result';
import { useCreateCamera, useDetectCamera, useTestConnection } from './use-add-camera';

export interface AddCameraDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Driver to preselect, e.g. "simulation" from "Try a simulated camera". */
  defaultDriver?: string;
}

/**
 * Add a camera: type the address and Detect, pick a result (or the model in the list), check the fields the
 * detection filled in, test, save. The form lives inside DialogContent, so closing the dialog drops every value
 * (credentials included) and aborts a running detection.
 */
export function AddCameraDialog({ open, onOpenChange, defaultDriver }: AddCameraDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 p-0 sm:max-w-2xl" onOpenAutoFocus={(event) => event.preventDefault()}>
        <AddCameraBody defaultDriver={defaultDriver} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

const COMMON_ONVIF_PORTS = [80, 8000, 8080];

type TextField = Exclude<CameraField, 'stream_with_account'>;

function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{children}</h3>
      {aside}
    </div>
  );
}

function fieldErrors(field: AnyFieldApi, show: boolean, server: string | undefined) {
  const errors = show ? (field.state.meta.errors as ({ message?: string } | string | undefined)[]) : [];
  const list = errors
    .map((e) => (typeof e === 'string' ? { message: e } : e))
    .filter((e): e is { message?: string } => Boolean(e?.message));
  if (server) list.push({ message: server });
  return list;
}

/** Waits for the catalog and drivers (cached for the session), so the form starts with its final options. */
function AddCameraBody({ defaultDriver, onDone }: { defaultDriver?: string; onDone(): void }) {
  const catalogList = useQuery(catalogQuery());
  const driverList = useQuery(driversQuery());
  const { data: settings } = useQuery(settingsQuery());
  if (catalogList.error || driverList.error) {
    return (
      <div className="p-6">
        <DialogHeader className="mb-4">
          <DialogTitle>Add camera</DialogTitle>
          <DialogDescription>The list of camera models did not load.</DialogDescription>
        </DialogHeader>
        <ErrorState
          error={catalogList.error ?? driverList.error}
          onRetry={() => {
            void catalogList.refetch();
            void driverList.refetch();
          }}
        />
      </div>
    );
  }
  if (!catalogList.data || !driverList.data) {
    return (
      <div className="flex flex-col gap-4 p-6" aria-busy="true">
        <DialogHeader>
          <DialogTitle>Add camera</DialogTitle>
          <DialogDescription>Loading camera models…</DialogDescription>
        </DialogHeader>
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-2/3" />
      </div>
    );
  }
  return (
    <AddCameraForm
      catalog={catalogList.data}
      drivers={driverList.data}
      simulationEnabled={settings?.simulation_enabled ?? false}
      defaultDriver={defaultDriver}
      onDone={onDone}
    />
  );
}

function AddCameraForm({
  catalog,
  drivers,
  simulationEnabled,
  defaultDriver,
  onDone,
}: {
  catalog: Catalog;
  drivers: Driver[];
  simulationEnabled: boolean;
  defaultDriver?: string;
  onDone(): void;
}) {
  const navigate = useNavigate();
  const { data: cameras } = useQuery(camerasQuery());
  const [initial] = useState(() => initialForm(defaultDriver, catalog, drivers));

  const detect = useDetectCamera();
  const test = useTestConnection();
  const create = useCreateCamera();

  // A field the user typed into is dirty (TanStack Form meta). Detection and model changes set values with
  // dontUpdateMeta, so they never mark a field dirty and never overwrite one that is.
  const [controller, setController] = useState<AbortController | null>(null);
  const [detection, setDetection] = useState<DetectResult>();
  const [detectError, setDetectError] = useState<string | null>(null);
  const [showAccount, setShowAccount] = useState(initial.showAccount);
  const [streamId, setStreamId] = useState<string | undefined>(initial.streamId);
  const [go2rtcOpen, setGo2rtcOpen] = useState(initial.go2rtcOpen);
  const [go2rtc, setGo2rtc] = useState({ host: '', stream: '' });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [serverErrors, setServerErrors] = useState<Partial<Record<CameraField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [testedKey, setTestedKey] = useState<string>();
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => () => controller?.abort(), [controller]);

  const choiceOf = useCallback((key: string) => resolveChoice(key, catalog, drivers), [catalog, drivers]);
  const schema = useMemo(() => makeCameraSchema(choiceOf), [choiceOf]);

  const form = useForm({
    defaultValues: initial.values,
    validators: { onChange: schema, onSubmit: schema },
    onSubmit: async ({ value }) => {
      setFormError(null);
      try {
        const created = await create.mutateAsync(toCameraCreate(value, choiceOf(value.model)));
        for (const warning of created.warnings) toast.warning(warning);
        toast.success(`${created.camera.name} added`);
        onDone();
        await navigate({ to: '/cameras/$cameraId', params: { cameraId: created.camera.id } });
      } catch (error) {
        showServerError(error);
      }
    },
  });

  const values = useStore(form.store, (state) => state.values);
  const submitted = useStore(form.store, (state) => state.submissionAttempts > 0);
  const submitting = useStore(form.store, (state) => state.isSubmitting);
  const choice = choiceOf(values.model);
  const connection = needsConnection(choice);
  const candidate = detection?.candidates.find((c) => c.catalog_id === values.model);

  function showServerError(error: unknown) {
    if (error instanceof ApiError && error.status === 409) {
      setServerErrors({ name: error.message, proxy_port: error.message });
      return;
    }
    if (error instanceof ApiError && error.status === 422 && Array.isArray(error.detail)) {
      const mapped: Partial<Record<CameraField, string>> = {};
      const rest: string[] = [];
      for (const issue of error.detail as { loc?: (string | number)[]; msg?: string }[]) {
        const message = String(issue.msg ?? '').replace(/^Value error, /, '');
        const field = fieldForLoc(issue.loc);
        if (field) mapped[field] = message;
        else rest.push(message);
      }
      setServerErrors(mapped);
      setFormError(rest.length > 0 ? rest.join(' ') : null);
      return;
    }
    setFormError(errorMessage(error));
  }

  /** Clears the server's complaint about a field the user changed. */
  function userEdit(name: CameraField) {
    setServerErrors((current) => (current[name] ? { ...current, [name]: undefined } : current));
  }

  function isDirty(name: CameraField): boolean {
    return form.getFieldMeta(name)?.isDirty ?? false;
  }

  function setIfUntouched(name: TextField, value: string) {
    if (isDirty(name)) return;
    if (form.getFieldValue(name) !== value) form.setFieldValue(name, value, { dontUpdateMeta: true });
  }

  /** Hands a field back to the automatic value (Fill in the default, stream toggle). */
  function release(name: TextField) {
    form.setFieldMeta(name, (meta) => ({ ...meta, isDirty: false }));
  }

  function refreshStream(key: string, detected: DetectCandidate | undefined, id: string | undefined) {
    const host = form.getFieldValue('onvif_host');
    setIfUntouched('stream_url', defaultStreamUrl(choiceOf(key), detected, host, id));
  }

  function applyModel(key: string, detected?: DetectCandidate) {
    const next = choiceOf(key);
    const fromDetection = detected ?? detection?.candidates.find((c) => c.catalog_id === key);
    form.setFieldValue('model', key, { dontUpdateMeta: !key });
    setServerErrors((current) => ({ ...current, model: undefined }));
    const port = fromDetection?.prefill.onvif_port ?? defaultPort(next);
    setIfUntouched('onvif_port', port != null ? String(port) : '');
    const id = recommendedStreamId(next);
    setStreamId(id);
    refreshStream(key, fromDetection, id);
    setGo2rtcOpen(next?.model?.picture.prefer === 'go2rtc_frame');
    if (needsConnection(next) && key) setShowAccount(true);
  }

  // First free proxy port from 2000, unless the user typed one.
  useEffect(() => {
    if (!cameras) return;
    setIfUntouched('proxy_port', String(firstFreePort(cameras.map((c) => c.proxy_port))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameras]);

  const probePorts = useMemo(() => {
    const ports = [...catalog.models.flatMap((m) => m.onvif?.ports ?? []), ...COMMON_ONVIF_PORTS];
    return [...new Set(ports)];
  }, [catalog]);

  function runDetect() {
    const host = form.getFieldValue('onvif_host').trim();
    setDetectError(null);
    if (!host) {
      setDetectError('Enter the camera address first.');
      return;
    }
    controller?.abort();
    const next = new AbortController();
    setController(next);
    setDetection(undefined);
    const typedPort = isDirty('onvif_port') ? Number(form.getFieldValue('onvif_port')) : NaN;
    detect.mutate(
      {
        body: {
          host,
          username: form.getFieldValue('onvif_username').trim(),
          password: form.getFieldValue('onvif_password'),
          port: Number.isInteger(typedPort) && typedPort > 0 && typedPort <= 65535 ? typedPort : null,
        },
        signal: next.signal,
      },
      {
        onSuccess: (result) => {
          if (next.signal.aborted) return;
          setDetection(result);
          const best = result.candidates[0];
          if (best && (best.confidence === 'high' || result.candidates.length === 1))
            applyModel(best.catalog_id, best);
          if (result.probes.some((p) => p.result === 'auth_required')) setShowAccount(true);
        },
        onError: (error) => {
          if (next.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
          setDetectError(errorMessage(error));
        },
      },
    );
  }

  function cancelDetect() {
    controller?.abort();
    detect.reset();
  }

  function runTest() {
    setTestError(null);
    const current = form.state.values;
    test.mutate(toCameraTest(current, choiceOf(current.model)), {
      onSuccess: () => setTestedKey(connectionKey(current)),
      onError: (error) => setTestError(errorMessage(error)),
    });
  }

  const modelOptions = useMemo(
    () => buildModelOptions({ catalog, drivers, candidates: detection?.candidates, simulationEnabled }),
    [catalog, drivers, detection, simulationEnabled],
  );
  const simulator = drivers?.find((d) => d.simulated);
  const streams = streamOptions(choice, candidate);
  const streamDefault = defaultStreamUrl(choice, candidate, values.onvif_host, streamId);
  const streamDetected =
    candidate?.prefill.stream?.source === 'camera' &&
    values.stream_url.trim() !== '' &&
    candidate.prefill.streams.some((s) => s.url === values.stream_url.trim());
  const go2rtcUrl = go2rtcFrameUrl(go2rtc.host, go2rtc.stream);
  const testStale = testedKey !== undefined && testedKey !== connectionKey(values);
  const testFailed = !testStale && test.data !== undefined && !(test.data.onvif.ok && test.data.image.ok);
  const settleDefault = choice?.driver?.capabilities.settle_min_seconds ?? 0.8;
  const portHint =
    choice?.model?.onvif && choice.model.vendor !== 'Other'
      ? `${choice.model.vendor} uses ${choice.model.onvif.ports.join(', ')}`
      : undefined;

  const textField = (
    name: TextField,
    label: ReactNode,
    options: {
      placeholder?: string;
      hint?: ReactNode;
      inputMode?: 'numeric' | 'decimal' | 'url' | 'text';
      autoComplete?: string;
      password?: boolean;
      onChanged?(value: string): void;
      onKeyDown?(event: React.KeyboardEvent<HTMLInputElement>): void;
      autoFocus?: boolean;
      className?: string;
      after?: ReactNode;
    } = {},
  ) => (
    <form.Field name={name}>
      {(field) => {
        const errors = fieldErrors(field, submitted, serverErrors[name]);
        const invalid = errors.length > 0;
        const Control = options.password ? PasswordInput : Input;
        return (
          <Field data-invalid={invalid || undefined} className={cn('gap-1.5', options.className)}>
            <FieldLabel htmlFor={`add-camera-${name}`}>{label}</FieldLabel>
            <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <Control
                  id={`add-camera-${name}`}
                  name={name}
                  value={field.state.value as string}
                  placeholder={options.placeholder}
                  inputMode={options.inputMode}
                  autoComplete={options.autoComplete ?? 'off'}
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus={options.autoFocus}
                  aria-invalid={invalid || undefined}
                  onBlur={field.handleBlur}
                  onKeyDown={options.onKeyDown}
                  onChange={(event) => {
                    userEdit(name);
                    field.handleChange(event.target.value);
                    options.onChanged?.(event.target.value);
                  }}
                />
              </div>
              {options.after}
            </div>
            {invalid ? (
              <FieldError errors={errors} />
            ) : options.hint ? (
              <FieldDescription className="text-xs">{options.hint}</FieldDescription>
            ) : null}
          </Field>
        );
      }}
    </form.Field>
  );

  return (
    <form
      noValidate
      className="flex flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void form.handleSubmit();
      }}
    >
      <DialogHeader className="border-b px-6 pt-6 pb-4 text-left">
        <DialogTitle>Add camera</DialogTitle>
        <DialogDescription>
          Type the camera&apos;s address and detect it, or pick the model in the list.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-col gap-6 px-6 py-5">
        {connection ? (
          <section
            className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-4"
            aria-label="Find the camera"
          >
            {textField('onvif_host', 'Camera address', {
              placeholder: '192.0.2.10',
              inputMode: 'url',
              autoFocus: true,
              onChanged: () => refreshStream(values.model, candidate, streamId),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  runDetect();
                }
              },
              after: (
                <Button type="button" onClick={runDetect} disabled={detect.isPending} className="shrink-0">
                  {detect.isPending ? <Loader2 className="animate-spin" /> : <Radar />}
                  Detect
                </Button>
              ),
            })}

            {showAccount ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {textField('onvif_username', 'Username', {
                  autoComplete: 'off',
                  hint: choice?.model?.hints.account,
                  className: 'sm:col-span-1',
                })}
                {textField('onvif_password', 'Password', { password: true, autoComplete: 'new-password' })}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowAccount(true)}
                className="inline-flex w-fit items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <KeyRound className="size-3.5" aria-hidden />
                Add the camera account (Tapo and iCSee need it to be detected)
              </button>
            )}

            {detect.isPending ? <DetectProgress ports={probePorts} onCancel={cancelDetect} /> : null}
            {detectError ? (
              <p role="alert" className="flex items-center gap-2 text-sm text-danger-ink">
                <AlertCircle className="size-4 shrink-0" aria-hidden />
                {detectError}
              </p>
            ) : null}
            {detection ? (
              <DetectResults
                result={detection}
                selected={values.model}
                onSelect={(c) => applyModel(c.catalog_id, c)}
                onDismiss={() => setDetection(undefined)}
              />
            ) : null}

            {simulationEnabled && simulator && !detection && !detect.isPending ? (
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <FlaskConical className="size-3.5" aria-hidden />
                No camera at hand?
                <button
                  type="button"
                  className="font-medium text-foreground underline-offset-2 hover:underline"
                  onClick={() => applyModel(simulator.id)}
                >
                  Try a simulated camera
                </button>
              </p>
            ) : null}
          </section>
        ) : (
          <section className="flex items-start gap-3 rounded-lg border bg-muted/30 p-4 text-sm">
            <FlaskConical className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex-1">
              <p className="font-medium">Simulated camera</p>
              <p className="text-muted-foreground">
                Nothing to connect. The app draws a test scene you can pan, tilt and calibrate.
              </p>
            </div>
            <Button type="button" variant="ghost" size="sm" onClick={() => applyModel('')}>
              Use a real camera
            </Button>
          </section>
        )}

        <section className="flex flex-col gap-4" aria-label="Camera">
          <SectionTitle>Camera</SectionTitle>
          <form.Field name="model">
            {(field) => {
              const errors = fieldErrors(field, submitted, serverErrors.model);
              const invalid = errors.length > 0;
              return (
                <Field data-invalid={invalid || undefined} className="gap-1.5">
                  <FieldLabel htmlFor="add-camera-model">Model</FieldLabel>
                  <Combobox
                    id="add-camera-model"
                    options={modelOptions}
                    value={field.state.value || undefined}
                    onChange={(value) => {
                      userEdit('model');
                      applyModel(value ?? '');
                    }}
                    placeholder="Choose the camera model"
                    searchPlaceholder="Search brand or model (tapo, icsee, bulb…)"
                    emptyLabel="No model matches. Try “Other ONVIF camera”."
                    aria-invalid={invalid || undefined}
                    fallbackLabel={field.state.value || undefined}
                  />
                  {invalid ? <FieldError errors={errors} /> : null}
                  {choice?.model ? (
                    <div className="flex flex-col gap-2 text-xs text-muted-foreground">
                      <p className="flex flex-wrap items-center gap-2">
                        <StatusBadge status={choice.model.status} />
                        {choice.model.distinguish}
                      </p>
                      {choice.model.hints.setup.length > 0 ? (
                        <div className="flex gap-2 rounded-md bg-info-bg px-3 py-2 text-info-ink">
                          <Info className="mt-px size-3.5 shrink-0" aria-hidden />
                          <ul className="flex flex-col gap-0.5">
                            {choice.model.hints.setup.map((hint) => (
                              <li key={hint}>{hint}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </Field>
              );
            }}
          </form.Field>
          <div className={cn('grid gap-4', connection && 'sm:grid-cols-[minmax(0,1fr)_9rem]')}>
            {textField('name', 'Name', { placeholder: 'Garden', autoComplete: 'off' })}
            {connection
              ? textField('onvif_port', 'ONVIF port', {
                  inputMode: 'numeric',
                  placeholder: defaultPort(choice)?.toString() ?? '2020',
                  hint: portHint,
                })
              : null}
          </div>
        </section>

        {connection ? (
          <section className="flex flex-col gap-4" aria-label="Picture">
            <SectionTitle>Picture</SectionTitle>
            {readsRtspDirectly(choice) ? (
              <div className="flex flex-col gap-2">
                {textField(
                  'stream_url',
                  <span className="flex items-center gap-2">
                    RTSP stream URL
                    {streamDetected ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-info-bg px-1.5 text-[11px] font-medium text-info-ink">
                        <Sparkles className="size-3" aria-hidden />
                        Detected
                      </span>
                    ) : null}
                  </span>,
                  {
                    placeholder: 'rtsp://CAMERA-IP:554/stream1',
                    inputMode: 'url',
                    hint: choice?.model?.hints.stream,
                    after:
                      streams.length > 1 ? (
                        <ToggleGroup
                          type="single"
                          variant="outline"
                          size="sm"
                          className="h-9 shrink-0"
                          value={streamId ?? ''}
                          aria-label="Stream"
                          onValueChange={(id) => {
                            if (!id) return;
                            setStreamId(id);
                            release('stream_url');
                            refreshStream(values.model, candidate, id);
                          }}
                        >
                          {streams.map((s) => (
                            <ToggleGroupItem
                              key={s.id}
                              value={s.id}
                              className="h-9 px-2.5 text-xs"
                              title={s.label}
                            >
                              {s.id === 'main' ? 'Main' : s.id === 'sub' ? 'Sub' : s.id}
                            </ToggleGroupItem>
                          ))}
                        </ToggleGroup>
                      ) : null,
                  },
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <form.Field name="stream_with_account">
                    {(field) =>
                      values.stream_url.trim() && !hasUserinfo(values.stream_url) ? (
                        <label className="flex items-center gap-2 text-xs text-muted-foreground">
                          <Switch
                            checked={field.state.value}
                            onCheckedChange={(checked) => field.handleChange(checked)}
                            aria-label="Sign in to the stream with the camera account"
                          />
                          Sign in to the stream with the camera account
                        </label>
                      ) : (
                        <span />
                      )
                    }
                  </form.Field>
                  {streamDefault && values.stream_url.trim() !== streamDefault ? (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto px-0 text-xs"
                      onClick={() => {
                        release('stream_url');
                        form.setFieldValue('stream_url', streamDefault, { dontUpdateMeta: true });
                      }}
                    >
                      <Wand2 className="size-3.5" />
                      Fill in the default
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="flex gap-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                <Info className="mt-px size-3.5 shrink-0" aria-hidden />
                <span>{choice?.model?.hints.stream}</span>
              </p>
            )}

            <div className="flex flex-col gap-2">
              {textField('snapshot_url', 'Snapshot URL', {
                placeholder: 'http://FRIGATE-HOST:1984/api/frame.jpeg?src=CAMERA',
                inputMode: 'url',
                hint: readsRtspDirectly(choice)
                  ? 'Optional. A go2rtc frame URL gives pictures in a fraction of a second.'
                  : 'Recommended for this model.',
              })}
              <Collapsible open={go2rtcOpen} onOpenChange={setGo2rtcOpen}>
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <ChevronDown
                      className={cn('size-3.5 transition-transform', go2rtcOpen && 'rotate-180')}
                      aria-hidden
                    />
                    Build it from Frigate&apos;s go2rtc
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="mt-2 flex flex-col gap-3 rounded-md border p-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field className="gap-1.5">
                        <FieldLabel htmlFor="add-camera-go2rtc-host">Frigate host</FieldLabel>
                        <Input
                          id="add-camera-go2rtc-host"
                          placeholder="192.0.2.20"
                          value={go2rtc.host}
                          autoComplete="off"
                          onChange={(event) => setGo2rtc((g) => ({ ...g, host: event.target.value }))}
                        />
                      </Field>
                      <Field className="gap-1.5">
                        <FieldLabel htmlFor="add-camera-go2rtc-stream">go2rtc stream name</FieldLabel>
                        <Input
                          id="add-camera-go2rtc-stream"
                          placeholder="garden"
                          value={go2rtc.stream}
                          autoComplete="off"
                          onChange={(event) => setGo2rtc((g) => ({ ...g, stream: event.target.value }))}
                        />
                      </Field>
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">
                        {go2rtcUrl || 'http://FRIGATE-HOST:1984/api/frame.jpeg?src=NAME'}
                      </code>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={!go2rtcUrl}
                        onClick={() => {
                          userEdit('snapshot_url');
                          form.setFieldValue('snapshot_url', go2rtcUrl);
                        }}
                      >
                        Use
                      </Button>
                    </div>
                    {streams.length > 0 && !readsRtspDirectly(choice) ? (
                      <p className="text-xs text-muted-foreground">
                        Camera streams for go2rtc:{' '}
                        {streams.map((s, index) => (
                          <span key={s.id}>
                            {index > 0 ? ', ' : null}
                            <code>
                              {s.url ??
                                catalogStreamUrl(
                                  choice?.model,
                                  values.onvif_host.trim() || 'CAMERA-IP',
                                  s.id,
                                )}
                            </code>
                            {s.id === recommendedStreamId(choice) ? ' (recommended)' : null}
                          </span>
                        ))}
                      </p>
                    ) : null}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </div>
          </section>
        ) : null}

        <section className="flex flex-col gap-4" aria-label="Frigate">
          <SectionTitle>Frigate</SectionTitle>
          <div className="grid gap-4 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-start">
            {textField('proxy_port', 'Proxy port', { inputMode: 'numeric', placeholder: '2000' })}
            <p className="text-xs text-muted-foreground sm:pt-7">
              Frigate talks ONVIF to this port instead of the camera. One port per camera, in the range
              published by the container (2000–2009 by default).
            </p>
          </div>
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <ChevronDown
                  className={cn('size-3.5 transition-transform', advancedOpen && 'rotate-180')}
                  aria-hidden
                />
                Advanced
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-3 max-w-xs">
                {textField('settle_min_seconds', 'Settle: minimum wait (s)', {
                  inputMode: 'decimal',
                  placeholder: String(settleDefault),
                  hint: 'How long the camera needs to stop moving after a preset recall. Empty uses the model default.',
                })}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </section>

        <TestResult result={test.data} error={testError} stale={testStale} />
        {formError ? (
          <p role="alert" className="flex items-start gap-2 text-sm text-danger-ink">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            {formError}
          </p>
        ) : null}
      </div>

      <div className="sticky bottom-0 flex flex-col-reverse gap-2 border-t bg-background px-6 py-4 sm:flex-row sm:items-center sm:justify-end">
        <Button type="button" variant="outline" onClick={runTest} disabled={test.isPending || !values.model}>
          {test.isPending ? <Loader2 className="animate-spin" /> : null}
          Test connection
        </Button>
        <Button type="submit" disabled={submitting || create.isPending}>
          {submitting || create.isPending ? <Loader2 className="animate-spin" /> : null}
          {testFailed ? 'Add anyway' : 'Add camera'}
        </Button>
      </div>
    </form>
  );
}
