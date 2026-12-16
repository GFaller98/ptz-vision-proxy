# PTZ Vision Proxy: notes for coding agents

## Project layout

| Path | What lives there |
| --- | --- |
| `app/` | FastAPI backend: API (`app/api`), camera drivers (`app/camera`), alignment (`app/control`), vision (`app/vision`), ONVIF proxy (`app/proxy`) |
| `app/api/schemas.py` | Request models |
| `app/api/schemas_out.py` | Response models. Every route sets `response_model=`; they are the front-end contract |
| `app/api/auth.py` | `/api/auth/{session,login,logout}` and the failed-login limiter |
| `app/web.py` | Serves the built SPA: `/assets` immutable, everything else `index.html` (`no-cache`, CSP) |
| `frontend/` | React SPA (Vite, React 19, TypeScript, Tailwind v4, shadcn/ui, TanStack Router, Query and Form) |
| `scripts/export-openapi.py` | Writes `frontend/openapi.json` from the FastAPI app |
| `tests/` | pytest suite |

The Docker image builds the front-end in a `node:24-alpine` stage and copies `frontend/dist` to `app/web`.
There is no server-rendered UI any more: FastAPI serves JSON under `/api` plus the built SPA. Form
`POST /login` and `POST /logout` stay as compatibility routes for scripts and old bookmarks.

## Back-end

```sh
docker build --target dev -t ptz-vision-proxy:dev .
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev pytest -q
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev ruff check app tests scripts
```

Run locally with the simulator (no real camera needed):

```sh
ENABLE_SIMULATION=true ADMIN_PASSWORD=PASSWORD-PASSWORD ADMIN_SESSION_SECRET=a-long-random-session-secret \
MASTER_ENCRYPTION_KEY=$(python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())") \
DATABASE_URL=sqlite:///./data/dev.db REFERENCES_DIR=./data/references LOG_DIR=./data/logs \
uvicorn app.main:app --port 8080
```

## Front-end

```sh
pnpm --dir frontend install
pnpm --dir frontend dev        # Vite on :5173, proxies /api to :8080 (PTZ_API=http://host:port to change)
pnpm --dir frontend lint
pnpm --dir frontend typecheck
pnpm --dir frontend test
pnpm --dir frontend build      # frontend/dist, served by FastAPI when present
```

### API contract

- Response shapes live in `app/api/schemas_out.py`. Change the model first, then the serializer.
- Regenerate the types after any API change and commit both files:
  `python scripts/export-openapi.py && pnpm --dir frontend gen:api`.
  CI fails when `frontend/openapi.json` or `frontend/src/api/schema.d.ts` is out of date.
- Never edit `openapi.json`, `src/api/schema.d.ts` or `src/routeTree.gen.ts` by hand. On merge conflicts,
  regenerate them.
- Use the aliases in `src/api/types.ts` (`Camera`, `PresetDetail`, `Alignment`, ...), not raw `components[...]`.

### Data fetching rules

- Components never call `fetch`. Reads use the `queryOptions` factories in `src/api/queries/`; writes use
  `useMutation` with `apiFetch` (`src/api/client.ts`). Keys come from `src/api/keys.ts`.
- Query errors render inline (`ErrorState`, a badge). Mutation errors toast automatically unless the mutation
  sets `meta: { silent: true }` and handles them.
- A 401 anywhere clears the cache and sends the user to `/login?redirect=...` once.
- Mutations that move a camera are never retried.
- Polling (see `src/api/queries/*`): camera list 10 s; camera detail 15 s; job 700 ms while running, 2.5 s idle on
  camera and preset pages, off on the dashboard; alignment 60 s through `limiter.alignment` (1 per tab);
  snapshots through `limiter.snapshot` (3 per tab), 5 s with a snapshot URL or simulator, 10 s for RTSP-only
  cameras (the server keeps the RTSP session warm for 15 s). Hidden tabs stop polling.
- Before its first picture, `SnapshotImage` shows the picture the server kept (`lastSnapshotQuery`,
  `GET /api/cameras/{id}/snapshot/last`, outside the snapshot limiter), dimmed and labelled.
- Cameras with `live_preview` (a go2rtc `frame.jpeg` snapshot URL) play video through `useLiveVideo`: a WebSocket
  to `/api/cameras/{id}/live` that the server relays from go2rtc, played with MSE. The picture underneath then
  polls every 30 s, and takes over when the video drops.
- `invalidateQueries({ queryKey: ['cameras'] })` never touches pictures or alignment; those have their own roots.
- Job-starting mutations (`useAlign`, `useCalibrate` in `src/api/mutations/jobs.ts`) seed the job cache. The job
  watcher (`components/job/job-events.ts`) refreshes the affected queries and toasts once when a job ends.

### UI rules

- Camera pictures go through `SnapshotImage` (never a raw `<img src="/api/.../snapshot">`). It keeps the last
  good frame, shows its age and never blanks.
- Picture editing builds on `FrameViewer` (`components/frame-viewer`): normalized coordinates (0..1, top-left
  origin, as the API uses), overlay picture with offset in source px, SVG and HTML layers, pointer events with
  coordinate helpers in `geometry.ts`.
- Shortcuts register with `useShortcut` (`src/lib/shortcuts.ts`) so they show in the "?" dialog and never fire
  while typing.
- Status colours: `success`, `warning`, `danger`, `info` with `-bg` and `-ink` variants (see
  `src/styles/globals.css`). Camera health comes from `cameraTone()` in `src/lib/tone.ts`.
- Text: sentence case, plain words, no exclamation marks.

### Nested scrolling (keep these fixes)

The shadcn components in `src/components/ui` carry fixes for scrolling inside dialogs. Keep them when
updating a component from the shadcn registry:

- `popover.tsx`: `Popover` is non-modal by default; `PopoverContent` stops `wheel` and `touchmove` from
  reaching the dialog's scroll lock, and caps itself to the available width and height.
- `command.tsx`: `CommandList` has `min-h-0 overscroll-contain`; use `CommandPopoverContent` for pickers.
- `dialog.tsx`: `DialogContent` has `max-h-[calc(100dvh-2rem)] overflow-y-auto`.
- `select.tsx`: `SelectContent` defaults to `position="popper"`; the viewport has `overscroll-contain`.
- `sheet.tsx`: use `SheetBody` for the scrolling middle.
- `scroll-area.tsx`: a `ScrollArea` inside a popover or dialog needs a bounded height (`min-h-0 flex-1` in a
  flex column), or it never scrolls.
- `combobox.tsx` is the standard picker for any list the user searches (accent-insensitive, groups, badges).

## Camera catalog

Two sources of truth, kept in step by `tests/test_catalog.py`:

- `DRIVERS` (`app/camera/drivers/`) says how a camera behaves: capabilities, default ONVIF port, settle time.
- `app/camera/catalog.json` says how to recognise a model and what to tell the user while adding it: vendor and
  model names, search aliases, ONVIF ports and fingerprint, RTSP paths, account and stream hints. Several
  catalog models can use one driver (the generic `onvif_generic` entry uses `tplink_tapo`). The simulator has
  no entry; the add-camera dialog takes it from `/api/drivers`.

`GET /api/catalog` serves the file. `POST /api/cameras/detect` (`app/camera/detect.py`) probes one address and
ranks the catalog models with `rank()` in `app/camera/catalog.py`.

### When you add a driver, a device or a firmware

Update the catalog in the same PR:

1. Add or change the entry in `catalog.json`. `id` is snake_case and unique. `driver` is a key of `DRIVERS`,
   `vendor` equals `DriverInfo.vendor`, and `onvif.ports[0]` equals `DriverInfo.default_onvif_port`.
2. Capture what the camera reports:
   `python -m app.camera.detect 192.0.2.10 --user admin` (it asks for the password). It prints the detection
   answer, a fingerprint block to paste under `onvif.fingerprint`, and a sanitized `GetDeviceInformation`
   answer. Save that as `tests/fixtures/onvif/<catalog-id>.device_info.xml` and read it before committing.
3. Set `verified: true` only for values you saw on real hardware. Anchor every regex with `^`. A match that
   relies on an unverified field never reaches "high" confidence.
4. If two models share an identity (the Gwell A28b and E27 bulb both report `Technology` / `IPC` /
   `Ver 2.1`), tell them apart with the firmware family or `lenses`, and write the difference in
   `distinguish`.
5. After changing the pydantic models in `catalog.py`, regenerate the schema:
   `python -m app.camera.catalog --schema`.
6. Run `pytest tests/test_catalog.py tests/test_detect.py`.
7. Keep the README sections "Tested hardware" and "Camera drivers" in agreement with the catalog.

`tests/test_catalog.py` fails when they drift: a driver without a catalog entry, an entry pointing at a
missing driver, a default port or vendor that differs from `DriverInfo`, a fixture that does not rank its own
entry first, a stale `catalog.schema.json`, a README without the driver id or the `docs` anchor, or private data
(an IP outside the documentation ranges, a MAC address, a serial number) in the catalog or the fixtures.

### Detection rules (keep them)

- One address, resolved once; loopback, multicast and reserved addresses get 422, public ones 403 unless
  `DETECT_ALLOW_PUBLIC=true`. Fixed ports only (catalog ONVIF ports, 80, 8000, 8080, the typed port); 554 gets
  a TCP connect check. No range or subnet scans.
- One detection at a time (429), 8 s in total, answers capped at 64 KB, lxml without DTDs or entities.
- Credentials only in the POST body, never in logs, URLs or answers. At most two authenticated attempts per
  port: Tapo locks the account after repeated failures.
- Never read or return serial numbers or MAC addresses. Messages use a fixed set of reasons (`no answer`,
  `refused`, `not ONVIF`, `credentials rejected`, `timeout`), never text from the camera.

## Public repo rules

- This repository is public. No real IP addresses (use 192.0.2.x, 198.51.100.x, 203.0.113.x), hostnames,
  serial numbers, MAC addresses, passwords, camera names or pictures of real places in code, fixtures, docs or
  screenshots. Use `admin` / `PASSWORD` style placeholders.
- Screenshots come from simulated cameras only.
- Docs, comments and commit messages: short plain sentences, active voice, no em dashes, no marketing words.
- Commits follow Conventional Commits. Never change the git identity or add AI attribution.
