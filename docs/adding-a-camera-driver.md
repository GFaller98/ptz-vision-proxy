# Adding a camera driver

This guide is for adding support for a camera model the app does not know yet. It covers when a new driver is
needed, how a driver is built, how the camera catalog and its tests fit in, and how to measure a camera before
you write the numbers into the driver.

The existing drivers are the best reference. Each one has a guide in [docs/cameras](cameras/README.md) that
explains why it is built the way it is.

## Do you need a driver?

Try the camera first with *Other ONVIF camera* in the add-camera dialog. That entry uses the `tplink_tapo`
driver, which is the generic ONVIF client with one small fault mapping. Calibration measures direction, scale,
gear slack, smallest step and motion latency, so a camera that behaves like a normal ONVIF PTZ camera needs no
code at all.

You need a driver when the camera does one of these:

| Camera behaviour | Example | What the driver does |
| --- | --- | --- |
| No `RelativeMove`, or it breaks the camera | XiongMai: `RelativeMove` stalls ONVIF for seconds | Emulate it with `ContinuousMove` and `Stop` |
| `ContinuousMove` is a fixed burst and `Stop` drops the connection | Gwell A28b and E27 | Emulate moves in whole bursts, never send `Stop` |
| No presets on the camera | Gwell | Virtual presets stored in the app, recalled open loop |
| Answers Frigate cannot use, or requests that break the camera | Gwell lacks PTZ spaces; XiongMai stalls on `RelativeMove` | Proxy hooks that answer, rewrite or refuse requests |
| A vendor fault that means "move too small" | Tapo `InvalidArgVal` | Map it to `MoveTooSmall` |
| Mechanical quirks calibration cannot always see | E27 bulb swings and loses one tilt burst on reversal | `min_backlash`, `settle_min_seconds` |
| Both lenses in one frame | Gwell and XiongMai A28b | Nothing: `ptz_lens()` crops any frame taller than it is wide |

A new model that behaves exactly like an existing driver needs only a catalog entry, not a driver. Several
catalog models can share one driver.

## What a driver is

Two sources of truth describe a camera, and `tests/test_catalog.py` keeps them in step:

- The driver (`app/camera/drivers/<id>/`) says how the camera behaves: its client, capabilities, default ONVIF
  port, settle time and proxy hooks.
- The catalog entry (`app/camera/catalog.json`) says how to recognise the model and what to tell the user while
  adding it: names and search aliases, ONVIF ports and fingerprint, RTSP paths, hints and a link to its guide.

The driver package looks like this:

```
app/camera/drivers/<vendor>_<model>/
  __init__.py   # DRIVER: a CameraDriver with DriverInfo, DriverCapabilities and create_client()
  client.py     # the CameraClient the control layer uses (protocol in app/camera/base.py)
  proxy.py      # optional ProxyHooks, when Frigate's requests need changing on their way through
```

Each camera row stores its driver id in `Camera.adapter_type`. Older databases store `onvif`, which the alias table
in `app/camera/drivers/__init__.py` maps to `tplink_tapo`. An unknown value falls back to `tplink_tapo` with a
warning.

## Step by step

### 1. Pick an id

Use `<vendor>_<model>` in snake_case, 20 characters or less (the `adapter_type` column is `String(20)`), for
example `acme_ptz100`. The id is stored in the database, so it never changes once released.

### 2. Write the client

The client implements the `CameraClient` protocol from `app/camera/base.py`:

```python
class CameraClient(Protocol):
    min_command: float      # smallest relative move known to be accepted (0 = no limit seen)
    motion_latency: float   # seconds before a move shows in the pictures

    async def discover(self) -> tuple[str, Capabilities, list[CameraPresetInfo]]: ...
    async def goto_preset(self, token: str) -> None: ...
    async def relative_move(self, pan: float, tilt: float) -> None: ...
    async def continuous_move(self, pan_velocity: float, tilt_velocity: float) -> None: ...
    async def stop(self) -> None: ...
    async def snapshot(self) -> np.ndarray: ...
```

Pan and tilt are in ONVIF generic units. A client that emulates a move reports it as supported in
`Capabilities`; `DriverCapabilities` says whether it is native.

Pick the closest starting point:

- **A normal ONVIF camera with one or two quirks.** Subclass `OnvifCameraClient` (`app/camera/onvif/client.py`,
  built on zeep) and override only what differs. `TapoCameraClient` is the shortest example: it sets the motion
  latency and overrides `_refusal()` to turn `InvalidArgVal` on `RelativeMove` into `MoveTooSmall`. Override
  `_capabilities()` when the camera's answers mislead (XiongMai reports status as unsupported because its
  `GetStatus` always says -1, -1).
- **A camera that needs emulated moves.** `XiongMaiCameraClient` emulates `RelativeMove` with timed
  `ContinuousMove` and `Stop` pulses, splits long moves below the camera's PTZ timeout, and resends a failed
  `Stop`.
- **A camera whose ONVIF server is fragile.** `GwellCameraClient` sends hand-made SOAP over httpx with the
  helpers in `app/camera/onvif/soap.py`, serialises every call behind one lock, asks for `Connection: close`,
  dead-reckons a pose and keeps virtual presets. `StreamPictures` (`app/camera/pictures.py`) gives it
  `snapshot()` from a snapshot URL or an RTSP stream. A model with the same protocol and a different motor only
  overrides `timing()`, as `GwellE27CameraClient` does.

Two client attributes matter to the control layer:

- `move_quantum`: the smallest move the camera can make at all, in units. `app/control/motion.py` rounds a
  smaller move up to one quantum, or drops it below half a quantum.
- `min_command`: the smallest move known to be accepted. Set it for emulated moves; for native ones the app
  learns it from `MoveTooSmall` refusals and splits small moves into a back-off and a forward move.

Dual-lens cameras that stack both lenses in one frame need nothing special: call `ptz_lens()` on the picture,
which keeps the bottom half of any frame taller than it is wide.

### 3. Fill in DriverInfo and DriverCapabilities

```python
class AcmeDriver(CameraDriver):
    info = DriverInfo(id="acme_ptz100", vendor="Acme", model="PTZ100", label="Acme PTZ100 (ONVIF)",
                      default_onvif_port=8000)
    capabilities = DriverCapabilities(
        relative_move_native=False,
        presets="native",
        status_reliable=False,
        stop_supported=True,
        motion_latency=2.5,
        nudge_fallback=2 * pulse_units(),
        move_quantum=pulse_units(),
    )
    proxy = AcmeProxyHooks()

    def create_client(self, camera_id, connection, *, persistent_stream=True):
        return AcmeCameraClient(host=connection.host, port=connection.port, username=connection.username,
                                password=connection.password, stream_url=connection.stream_url,
                                snapshot_url=connection.snapshot_url, profile_token=connection.profile_token,
                                persistent_stream=persistent_stream,
                                motion_latency=self.capabilities.motion_latency)


DRIVER = AcmeDriver()
```

`DriverInfo`:

| Field | Meaning |
| --- | --- |
| `id` | Stored in `Camera.adapter_type`, 20 characters or less |
| `vendor`, `model` | Shown in `/api/drivers`. `vendor` must equal the catalog entry's `vendor`. |
| `label` | What the user sees when picking the driver |
| `default_onvif_port` | Must equal the catalog entry's `onvif.ports[0]`. `None` only for a driver that does not talk ONVIF. |
| `needs_connection` | `False` when there is no host, credentials or stream to fill in (the simulator) |
| `simulated` | Only offered when `ENABLE_SIMULATION=true` |

`DriverCapabilities`. The app reads `motion_latency`, `nudge_fallback`, `presets`, `min_offset_fraction`,
`min_backlash` and `settle_min_seconds`; the other fields describe the camera in `/api/drivers`.

| Field | Meaning | Examples |
| --- | --- | --- |
| `relative_move_native` | `False` when the client emulates `RelativeMove` | Tapo `True`; Gwell, XiongMai `False` |
| `presets` | `"native"` on the camera, `"virtual"` stored by the app | Gwell `"virtual"` |
| `status_reliable` | `GetStatus` reports a real position | XiongMai `False` (-1, -1) |
| `stop_supported` | `Stop` works without dropping the connection | Gwell `False` |
| `motion_latency` | Seconds before a move shows in the pictures, used until calibration measures it | Tapo 2.5, Gwell A28b 4.5 |
| `nudge_fallback` | Size of a tap nudge in units before calibration | Tapo 0.01; E27 one burst |
| `move_quantum` | Smallest possible move in units, 0 for no limit | Gwell one burst (0.02); XiongMai one pulse (0.01) |
| `min_offset_fraction` | Alignment's search range and safety limit never go below this fraction of the frame width | Gwell 0.25, for open-loop preset recalls |
| `min_backlash` | Gear slack per axis (pan, tilt) in units that calibration never goes below | E27 `(0.0, one burst)` |
| `settle_min_seconds` | *Settle: minimum wait* for a new camera of this model; `None` uses 0.8 s | E27 5.0 |

`tests/test_drivers.py` checks that `client.motion_latency` equals `capabilities.motion_latency`, so pass it
through in `create_client()`.

### 4. Add proxy hooks if Frigate needs them

The proxy (`app/proxy/passthrough.py`) forwards Frigate's ONVIF requests to the camera and handles `GotoPreset`
itself: it lets the recall through, then aligns. A driver changes that through `ProxyHooks`
(`app/camera/drivers/base.py`). Every hook defaults to the normal path, so override only what you need. A hook
that returns `None` means "use the normal path".

| Hook | When it runs | Used by |
| --- | --- | --- |
| `intercept(ctx, request)` | Before forwarding, after manual-control requests have cancelled a running alignment. Return a `Response` to answer locally. Never call `ctx.forward` with the same request from here. | Gwell answers GetNodes, GetStatus, GetPresets and others itself; XiongMai refuses `RelativeMove` |
| `rewrite_request(ctx, request)` | Just before a request goes to the camera | Gwell adds `Connection: close` |
| `rewrite_response(ctx, operation, content)` | On the camera's XML answer, after its addresses point at the proxy | Gwell adds PTZ spaces to `GetProfiles`; XiongMai hides relative and absolute spaces |
| `continuous_move(ctx, request)` | A held arrow from Frigate (not a tap turned into a nudge) | Gwell runs it through the client; XiongMai first ends the app's own move |
| `stop(ctx, request)` | A `Stop` that is not the end of a tap | Gwell answers locally |
| `goto_preset(ctx, request)` | Frigate calls a preset. Return `(answer, camera_moved)`. With `camera_moved=False` the proxy leaves the move to alignment, or calls the client's `goto_preset` when the preset has no alignment set up. | Gwell answers at once for virtual presets |
| `upstream_error(ctx, request, error)` | The camera did not answer (refused, dropped, timed out). `None` gives a plain 502. | Gwell answers with a SOAP fault |

`ProxyContext` gives the hook the camera row (read columns only), the proxy's base URL, the shared client
(`ctx.client()`), the normal forward path (`ctx.forward`) and the camera's stored presets (`ctx.presets()`).

Use `soap_fault()` from `app/camera/onvif/soap.py` for refusals, with `ter:ActionNotSupported` as the subcode.
Frigate handles a SOAP fault better than a dropped connection or a bare 502. The simulator's `proxy.py` is an
example that answers every request locally.

### 5. Register the driver

Import the package in `app/camera/drivers/__init__.py` and add its `DRIVER` to the tuple that builds `DRIVERS`.
The API accepts every registered id as `adapter_type`; nothing in the front-end needs to change, because the
add-camera dialog reads `/api/drivers` and `/api/catalog`.

### 6. Add the catalog entry

Add an entry to `app/camera/catalog.json`. The add-camera dialog's model picker, detection and setup hints all
come from it. An abridged example for the XiongMai camera:

```json
{
  "id": "xiongmai_icsee_a28b",
  "driver": "xiongmai_icsee_a28b",
  "vendor": "XiongMai (iCSee)",
  "brand_aliases": ["icsee", "xiongmai", "xm"],
  "model": "A28b (XM535, dual lens)",
  "model_aliases": ["a28b", "xm535", "icsee a28b"],
  "status": "tested",
  "distinguish": "Set up in the iCSee app; ONVIF on port 8899; both lenses stacked in one frame",
  "onvif": {
    "ports": [8899],
    "device_service_path": "/onvif/device_service",
    "auth": "ws_security",
    "close_connection": false,
    "fingerprint": {
      "manufacturer": {"regex": "^H264$", "verified": true},
      "model": {"regex": "^XM535_", "verified": true}
    },
    "lenses": "stacked"
  },
  "rtsp": {
    "port": 554,
    "direct_read": true,
    "streams": [
      {"id": "main", "path": "/cam/realmonitor?channel=0&subtype=0", "resolution": "2304x2592", "recommended": true}
    ]
  },
  "picture": {"prefer": "go2rtc_frame"},
  "hints": {
    "account": "The camera account from the iCSee app. Used for ONVIF and RTSP.",
    "stream": "The main stream works directly; a go2rtc restream or frame.jpeg is lighter on the camera.",
    "setup": ["Keep Frigate autotracking off for this camera."]
  },
  "docs": "docs/cameras/xiongmai-icsee-a28b.md"
}
```

The real entry also matches `hardware_id` and `firmware`, and its `docs` still points at a README anchor. New
entries should link their own guide in `docs/cameras/`, as shown.

| Field | Rule |
| --- | --- |
| `id` | snake_case, unique. Usually the driver id, unless several models share a driver. |
| `driver` | A key of `DRIVERS` |
| `vendor` | Equal to `DriverInfo.vendor` |
| `brand_aliases`, `model_aliases` | Lowercase, unique. What people type in the model search (`tapo`, `bulb`, `xm535`). |
| `status` | `tested` (seen on hardware), `unverified` or `fallback` |
| `distinguish` | How to tell this model from a look-alike. Required in practice when two models share an identity. |
| `onvif.ports` | The first one equals `DriverInfo.default_onvif_port`. Detection probes these ports. |
| `onvif.auth` | `ws_security`, `digest` or `ignored` (the camera accepts any password) |
| `onvif.close_connection` | `true` when the camera drops kept-alive sockets |
| `onvif.fingerprint` | Regexes for `manufacturer`, `model`, `hardware_id`, `firmware`, each anchored with `^`, with `verified` |
| `onvif.lenses` | `single`, `stacked` or `stacked_or_single`. Detection compares it with the stream sizes. |
| `rtsp.direct_read` | `false` when the app cannot read the camera's RTSP itself (Gwell) |
| `picture.prefer` | `rtsp` or `go2rtc_frame` |
| `hints` | The account, stream and setup notes the dialog shows |
| `docs` | The camera's guide, for example `docs/cameras/acme-ptz100.md` |

Capture what the camera reports with the detection command. It asks for the password:

```sh
python -m app.camera.detect 192.0.2.40 --user admin
```

It prints the detection answer, a fingerprint block to paste under `onvif.fingerprint`, and a sanitized
`GetDeviceInformation` answer. Save that as `tests/fixtures/onvif/<catalog-id>.device_info.xml` and read it before
you commit: it must hold no serial number, MAC address or real IP address.

Rules that keep detection honest (see the *Camera catalog* section of [CLAUDE.md](../CLAUDE.md)):

- Set `verified: true` only for values you saw on real hardware. A match that relies on an unverified field never
  reaches "high" confidence.
- Anchor every regex with `^`.
- If two models share an identity (the Gwell A28b and E27 bulb both report `Technology` / `IPC` / `Ver 2.1`), tell
  them apart with the firmware family or `lenses`, and write the difference in `distinguish`.
- After changing the pydantic models in `app/camera/catalog.py`, regenerate the schema:
  `python -m app.camera.catalog --schema`.

### 7. The sync tests

`tests/test_catalog.py` fails when the driver and the catalog drift apart:

- a driver without a catalog entry, or an entry pointing at a missing driver;
- a default ONVIF port or vendor that differs from `DriverInfo`;
- a regex that does not compile or is not anchored, or a `tested` model that rests on unverified fields;
- a fixture that does not rank its own entry first;
- a stale `catalog.schema.json`;
- a `README.md` that does not mention the driver id in backticks, or, when `docs` has a `#anchor`, has no heading
  for that anchor;
- private data in the catalog or the fixtures: an IP address outside the documentation ranges (192.0.2.x,
  198.51.100.x, 203.0.113.x), a MAC address or a serial number.

Run the catalog and detection tests:

```sh
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev pytest -q tests/test_catalog.py tests/test_detect.py
```

### 8. Tests for the driver

`tests/test_drivers.py` runs consistency checks against every registered driver: id length, a client that keeps
the driver's motion latency, a valid preset mode, a positive nudge, a `ProxyHooks` instance, and an
`adapter_type` the API accepts. You get those for free once the driver is registered.

Add a `tests/test_<model>.py` for the behaviour that is specific to your camera. The existing ones show the
pattern: `tests/test_icsee.py` stubs the zeep PTZ service and puts a fake upstream behind the proxy, and
`tests/test_gwell.py` uses a fake camera that records every request and drops the connection on the calls the
real firmware cannot answer. `tests/test_e27.py` reuses it for the bulb's timing. Nothing in the test suite talks to
the network. Cover at least:

- the emulated move: what it sends, in which order, and how it rounds moves below the quantum;
- every proxy hook you override: refused requests, rewritten answers, local answers;
- the driver's capability values that the app reads (slack floor, settle default).

Run the whole suite and the linter before you open a pull request:

```sh
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev pytest -q
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev ruff check app tests scripts
```

### 9. Documentation

- Write `docs/cameras/<model>.md` with the same sections as the existing guides, and add a row to the index in
  [docs/cameras/README.md](cameras/README.md).
- Add the driver id to the *Camera drivers* table and the model to *Tested hardware* in the main README. The
  catalog test checks that the id is there.
- Update the *Camera catalog* section of `CLAUDE.md` if you add a rule that a coding agent must follow.
- The repository is public. Use 192.0.2.x addresses, `admin` / `PASSWORD`, neutral camera names, and screenshots
  from the simulator only.

## Measuring a new camera

The numbers in a driver come from measurements on real hardware, not from the vendor's data sheet. This is how
the existing drivers were measured. Write down the firmware string and the picture size with every number.

### Set up a test bench

- Point the camera at a detailed, still scene: buildings, fences, signs. Avoid sky, plain walls and trees.
- Read the PTZ lens at 640 px wide (the sub stream, or go2rtc's frame URL). All pixel figures in the camera
  guides are at that width, which makes models comparable.
- Use the same picture path you will use in production. A re-encoder or restream adds seconds of delay.
- Keep the camera's own app closed: it moves the camera and holds stream sessions.

The app's vision code measures picture shifts precisely enough for all of this. A small script, run in the dev
image with access to the camera's network, is all you need:

```python
import asyncio
import time

from app.camera.onvif.client import OnvifCameraClient
from app.camera.pictures import ptz_lens
from app.vision.imaging import structure, work_scale
from app.vision.matcher import global_shift

client = OnvifCameraClient("192.0.2.40", 8000, "admin", "PASSWORD", stream_url="",
                           snapshot_url="http://192.0.2.20:1984/api/frame.jpeg?src=test")
SETTLE = 6.0  # longer than the motion latency plus any swing


async def still():
    await asyncio.sleep(SETTLE)
    return ptz_lens(await client.snapshot())


def shift(before, after):
    """Picture shift in source px (dx, dy) and the match score."""
    dx, dy, score = global_shift(structure(before), structure(after))
    scale = work_scale(before)
    return round(dx / scale, 1), round(dy / scale, 1), round(score, 2)


async def pulse(seconds, x=0.5, y=0.0):
    sent = time.monotonic()
    await client.continuous_move(x, y)
    answered = time.monotonic() - sent
    await asyncio.sleep(seconds)
    await client.stop()
    return answered


async def main():
    before = await still()
    for seconds in (0.05, 0.1, 0.2, 0.1, 0.05):
        round_trip = await pulse(seconds)
        after = await still()
        print(f"{seconds:.2f} s pulse, round trip {round_trip:.2f} s, shift {shift(before, after)}")
        before = after


asyncio.run(main())
```

For a camera whose ONVIF server is fragile, zeep's requests may not work (the Gwell cameras ignore zeep's
`PanTilt` namespace). Start from `GwellCameraClient` or the helpers in `app/camera/onvif/soap.py` instead.

### What to measure

**1. The ONVIF surface.** Send each request once and note what happens: a normal answer, a SOAP fault, a closed
connection, or no answer. After any failure, check that `GetDeviceInformation` still answers, and time how long
it takes to recover. That is how the XiongMai `RelativeMove` stall was found: the call closed the connection and
the server stayed silent for a few seconds. Check whether `GetStatus` returns a position that changes when the
camera moves.

**2. How a move is made.** Find out which of these the camera does:

- `RelativeMove` works: use it, and find the smallest size it accepts (the Tapo refuses 0.01 units or less).
- `ContinuousMove` runs until `Stop`: emulate `RelativeMove` with timed pulses (XiongMai).
- `ContinuousMove` runs a fixed burst and `Stop` is missing: emulate in whole bursts (Gwell).

To tell a burst from a pulse, send one `ContinuousMove` without `Stop` and watch the picture. To check whether
the velocity matters, repeat at 0.1, 0.3, 0.6 and 1.0 and compare the shifts. The Gwell cameras move the same
distance at every velocity.

**3. Burst or pulse size.** Send one burst (or one pulse of a fixed length) at a time, wait until the picture is
still, and measure the shift. Repeat at least five times per axis and direction, and report the range. Results
so far, at 640 px wide:

| Camera | One step | Spread |
| --- | --- | --- |
| Gwell A28b | one burst, 26-40 px | about 20 % (9 out and 9 back ended 40 px off) |
| Gwell E27 bulb | one burst of about 1 s, 75-78 px pan, 64-72 px tilt | small on pan |
| XiongMai A28b | 0.05 / 0.1 / 0.2 s pulses: pan 12 / 20 / 29 px, tilt 0-6 / 28 / 68 px | 0.05 s tilt unreliable |

Short pulses are not proportional to their length because the motor ramps up. The shortest pulse that moves
both axes every time becomes the driver's minimum (0.1 s on the XiongMai).

**4. Calls that overlap.** Send two calls 0.3 s apart, then four, and compare with one. On the A28b two calls give
about two bursts and four give three or four. On the E27 bulb two calls within 1 s move as far as one, so the
driver spaces emulated calls one burst plus a 0.2 s margin apart.

**5. Round trip.** Time each call from send to answer, with the motor idle and while it runs. The Gwell A28b takes
0.21 s idle and 0.6-0.7 s while moving; the E27 bulb 0.23-0.25 s. This decides how fast a held move can repeat.

**6. Motion latency.** The time from sending a move until it first shows in the pictures. Poll the snapshot every
0.2 s after the command and note when the shift first exceeds a few pixels. Calibration does the same as its
first step (`_measure_latency()` in `app/control/calibration.py`): it times a 0.04-unit pan move from the moment
it is sent and stores the result with a margin. Results so far:

| Picture path | Delay |
| --- | --- |
| Tapo `stream1` read directly | 1.1-1.8 s |
| go2rtc reading the camera directly | 2-4 s |
| go2rtc restream of an ffmpeg re-encoder | 4.5-7 s |

Set the driver's `motion_latency` a little above what you measured on a typical path. Too low makes the app
accept a picture from before the move; too high only slows down moves too small to see.

**7. Gear slack.** Move three steps one way, then three steps back, measuring the shift after each one. The steps
after a reversal that move less than a full step show the slack. On the E27 bulb three moves up moved 0, +53 and
+64 px, then three moves down moved -4, -97 and -66 px: tilt loses about one burst on each reversal. Calibration
measures slack the same way, but a camera that swings can hide it. If your measurement shows slack that
calibration misses, set `min_backlash` for that axis.

**8. Settle and swing.** After a move, take a picture every 0.2 s and compare each with the last one. The time
until the shift stays under one pixel is the settle time. The E27 bulb hangs from its socket and swings for about
5 s, so its driver sets `settle_min_seconds=5.0`.

**9. Preset recall.** For native presets, save a preset, move away, recall it, and measure the shift against the
saved picture. Repeat from both sides. The XiongMai camera's own recall lands within about 4 px.

### From measurements to driver values

| Measurement | Driver value |
| --- | --- |
| Smallest burst or pulse, in units | `move_quantum`, and the client's `min_command` |
| A tap that moves the picture a visible 20-80 px | `nudge_fallback` |
| Motion latency on a typical picture path | `motion_latency` |
| Slack that calibration misses | `min_backlash` |
| Settle or swing time | `settle_min_seconds` |
| Open-loop preset recall | `presets="virtual"` and `min_offset_fraction` (0.25 on Gwell) |
| Units per second of motor | `SECONDS_PER_UNIT` in the client. Choose it so one step is about 0.02 units, calibration's first probe. |

Then add the camera in the app and run calibration on real hardware. Compare its scale, smallest step and slack
with your own numbers, and run a few alignments from a known drift (move away by one or two steps, then call the
preset). The distance where alignment stops is the precision to put in the camera's guide. Calibration also
recommends a tolerance; do not go below the smallest step, or alignment moves back and forth around the target.

### Using the simulator

The built-in simulated camera (`app/camera/drivers/simulation/`) can imitate a camera's mechanics in tests. Its
`SimState` has a minimum step, random move error, separate pan and tilt scale and slack, a refusal threshold like
the Tapo's, preset recall error and a picture delay. `SimulatorCameraClient.reset(camera_id, ...)` sets them for
one test. Use it to check that calibration and alignment cope with your camera's numbers before you try them on
hardware.

Screenshots for the docs come from the simulator too. Start the app with `ENABLE_SIMULATION=true` and add a
*Simulated camera*:

![Add camera dialog, taken from the simulator](screenshots/add-camera.png)
