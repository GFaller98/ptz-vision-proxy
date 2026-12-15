# PTZ Vision Proxy

**Visual snap-back for cheap PTZ cameras.** Affordable pan/tilt cameras (TP-Link Tapo and similar) never return to a
preset at exactly the same spot: every recall lands a few pixels off, and the error is different each time.
PTZ Vision Proxy sits between [Frigate](https://frigate.video) and the camera. When a preset is called, it compares
the live picture with a view you saved and nudges the camera until the two match, in daylight, at night under
street lamps, and in infrared.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.12](https://img.shields.io/badge/python-3.12-blue.svg)
![Docker](https://img.shields.io/badge/runs%20in-Docker-2496ED.svg)

![How it works: Frigate calls a preset, the camera stops 41 px off the saved view, PTZ Vision Proxy finds the landmarks with machine vision and corrects the camera to within 1 px in two moves](docs/how-it-works.gif)

*A real run of the app's calibration and correction code on its built-in simulated camera: the preset recall misses
by 41 px, the proxy matches the live picture to the saved view and corrects it in two moves. Rendered by
[`scripts/render-demo-gif.py`](scripts/render-demo-gif.py); only the frames between moves are interpolated.*

```
Frigate ──ONVIF──▶ PTZ Vision Proxy ──ONVIF──▶ camera
                         │ GotoPreset? → let it through, then look at the picture and correct
                         └ everything else (manual pan/tilt, status, profiles…) → passed straight through
```

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Tested hardware](#tested-hardware)
- [Camera drivers](#camera-drivers)
  - [Gwell / Yoosee A28b](#gwell--yoosee-a28b)
  - [Gwell / Yoosee E27 bulb](#gwell--yoosee-e27-bulb)
  - [XiongMai iCSee A28b](#xiongmai-icsee-a28b)
- [Quick start (no camera needed)](#quick-start-no-camera-needed)
- [Installation with a real camera](#installation-with-a-real-camera)
- [Configuration](#configuration)
- [Deploying to a home-lab server](#deploying-to-a-home-lab-server)
- [Security](#security)
- [Known limitations](#known-limitations)
- [Development](#development)
- [License](#license)

## Features

- **Transparent ONVIF proxy.** Frigate talks to the proxy exactly as it would talk to the camera, with the camera's
  own username and password. Every request is forwarded unchanged, so manual pan/tilt, autotracking and presets keep
  working. When the request is `GotoPreset`, alignment starts after the camera has moved. Presets called from
  Frigate's UI *and* its API are covered (Frigate's UI preset buttons don't go through MQTT, so an ONVIF proxy is the
  only reliable hook).
- **Calibration, not assumptions.** The camera makes about 30 small test moves (1–4 minutes) so the app can measure which way the
  motors move the picture (upside-down and "mixed" mountings are detected), how many pixels one unit moves, the gear
  slack, the smallest possible step and how repeatable the motor is. It first times how long a move takes to show in
  the pictures and waits at least that long after each move. A restream or a re-encoder (go2rtc, ffmpeg) can add
  several seconds to the camera's own delay.
- **Safe correction loop.** The loop stops when the view is within tolerance and never moves further than a safety
  limit. If the error grows, it reduces the gain; if that keeps happening, it sends the camera back to the preset.
  It never moves when the picture doesn't match a saved view.
- **Lighting-robust matching.** Matching uses edge structure rather than colour or brightness. Save one view per
  lighting condition (daylight, night with lamps, infrared); the best-matching view is used automatically. When the
  app sees new lighting, it offers that picture as a suggested view for you to approve.
- **Click-to-map landmarks.** Click a fixed object (a post, sign, mailbox or corner). The app picks the area around it
  and grades it green, yellow or red with a reason. It rejects repeating patterns, plain areas, the on-screen clock
  and things that move between two frames, such as leaves.
- **At-a-glance overview with one-click correction.** The home page measures how far each camera is from its
  preset right now. When a camera has drifted, **Correct now** nudges it back from where it is; when it is too far off
  to correct in place, **Re-send to preset** recalls the preset and aligns again.
- **Ignore areas.** Paint over trees, sky or a busy street so they are never used for matching.
- **Consistent taps (optional).** A short tap on Frigate's arrows becomes one fixed-size move instead of a move whose
  length depends on network delay. Holding an arrow still moves normally.
- **Activity log.** Every calibration, alignment and saved view is recorded per camera, with the measured error.
- **Built-in simulator.** A physically honest simulated PTZ camera (imprecise motors, gear slack, upside-down mount,
  timestamp overlay, wind-blown trees, three lighting modes) so you can try the whole app without hardware.
- **Encrypted credentials.** Camera passwords and stream URLs are stored encrypted (Fernet) in a local SQLite file.

## Screenshots

| Cameras overview | Camera page |
| --- | --- |
| [![Cameras overview with live alignment status](docs/screenshots/cameras.png)](docs/screenshots/cameras.png) | [![Camera page with calibration, presets, Frigate snippet and activity log](docs/screenshots/camera.png)](docs/screenshots/camera.png) |
| How far each camera is from its preset right now, with one-click **Correct now**. | Step-by-step checklist: connection, calibration, presets, Frigate. |

| Preset set-up | Add a camera |
| --- | --- |
| [![Preset set-up with landmarks and saved views](docs/screenshots/preset.png)](docs/screenshots/preset.png) | [![Add-camera form](docs/screenshots/add-camera.png)](docs/screenshots/add-camera.png) |
| Saved view with graded landmarks, one view per lighting condition. | Test the ONVIF connection and picture before saving. |

*Screenshots show the built-in simulated camera.*

## Tested hardware

| Component | Tested with | Notes |
| --- | --- | --- |
| Camera | **TP-Link Tapo TC40** | ONVIF port 2020, `stream1` RTSP. |
| Camera | **TP-Link Tapo C500** | ONVIF port 2020, `stream1` RTSP. |
| Camera | **Gwell / Yoosee A28b** (firmware 46.00.x) | ONVIF port 5000, PTZ lens read at 640x360 through a go2rtc restream. See [Gwell / Yoosee A28b](#gwell--yoosee-a28b). |
| Camera | **XiongMai iCSee A28b** (XM535, firmware V5.07.X02, ONVIF 21.06) | ONVIF port 8899, PTZ lens read at 640x360 through a go2rtc restream. See [XiongMai iCSee A28b](#xiongmai-icsee-a28b). |
| Camera | **Gwell / Yoosee E27 bulb** (firmware 33.00.25) | ONVIF port 5000, `onvif2` (640x360) read through a go2rtc restream. See [Gwell / Yoosee E27 bulb](#gwell--yoosee-e27-bulb). |
| NVR | **Frigate** (latest stable release, December 2026) | Cameras configured with `onvif:` pointing at the proxy. |
| Host | Docker on a Linux x86-64 home-lab server; Docker Desktop on Windows 11 | `linux/arm64` (Raspberry Pi) images can be built but have not been tested. |

The Tapo test cameras were mounted in their factory (upside-down) orientation, where pan behaves normally but
tilt is reversed. Calibration measures this per camera, so any mounting works.

**Other cameras.** Any ONVIF camera that supports `RelativeMove` and offers an RTSP stream (or an HTTP snapshot URL)
should work, because the app measures the camera's behaviour instead of assuming it. Only the models above have been
tested; reports for other cameras are welcome.

Measured Tapo quirks the app handles: `RelativeMove` is refused unless the move is larger than 0.01 units; pan moves
about 4,500 px per unit and tilt about 1,300 px per unit at 1920 px wide; gear slack is noticeable on tilt; the move
only shows in the RTSP stream 1.1–1.8 s after the command and the picture stays blurry for 1–3 s afterwards.

## Camera drivers

Camera-specific code lives in drivers under `app/camera/drivers/`, one folder per vendor and model family. Each
camera row stores its driver id in the `adapter_type` column. Five drivers exist today:

| Driver id | Camera | Notes |
| --- | --- | --- |
| `tplink_tapo` | TP-Link Tapo over ONVIF | The default. Cameras saved as `onvif` by earlier versions use this driver. |
| `gwell_yoosee_a28b` | Gwell / Yoosee A28b, and single-lens Yoosee units with the same Gwell ONVIF stack | ONVIF port 5000. No presets on the camera, RelativeMove emulated. See [Gwell / Yoosee A28b](#gwell--yoosee-a28b). Calibrated on an A28b; precision about 16 px at 640 px wide. |
| `gwell_yoosee_e27` | Gwell / Yoosee E27 lamp-socket PTZ bulb | ONVIF port 5000. Same stack as the A28b with a longer motor burst, a known tilt slack and a 5 s settle wait. See [Gwell / Yoosee E27 bulb](#gwell--yoosee-e27-bulb). Tested on hardware. |
| `xiongmai_icsee_a28b` | XiongMai XM535 sold as iCSee A28b (dual lens) | ONVIF port 8899. Presets on the camera, RelativeMove emulated. See [XiongMai iCSee A28b](#xiongmai-icsee-a28b). Calibrated on two units: precision about 26 px, the camera's own preset recall lands within about 4 px with this app. |
| `simulation` | Built-in simulated camera | Only offered when `ENABLE_SIMULATION=true`. |

`GET /api/drivers` lists the drivers this server offers, with their default ONVIF port and capabilities. A camera
that is not a Tapo but behaves like one over ONVIF (see *Other cameras* above) can use `tplink_tapo`.

### Adding a camera driver

A driver is a small package:

```
app/camera/drivers/<vendor>_<model>/
  __init__.py   # DRIVER: a CameraDriver with DriverInfo, DriverCapabilities and create_client()
  client.py     # the CameraClient the control layer uses (app/camera/base.py)
  proxy.py      # optional ProxyHooks, when Frigate's ONVIF requests need changing on their way through
```

1. Pick an id of 20 characters or less, for example `acme_ptz100`. It is stored in the database.
2. Write the client. For an ONVIF camera, subclass `OnvifCameraClient` from `app/camera/onvif/client.py` and
   override only what the camera does differently. `TapoCameraClient` is a short example: it sets the motion
   latency and maps one SOAP fault to `MoveTooSmall`. Cameras that need hand-made SOAP can use the helpers in
   `app/camera/onvif/soap.py`, and `StreamPictures` from `app/camera/pictures.py` for pictures; the Gwell
   client is an example.
3. Fill in `DriverInfo` (vendor, model, label, default ONVIF port) and `DriverCapabilities` (native or emulated
   RelativeMove, native or virtual presets, whether GetStatus and Stop work, motion latency, tap nudge size).
   Two optional fields cover mechanical quirks: `min_backlash` is a gear slack per axis that calibration never
   goes below, and `settle_min_seconds` is the settle wait a new camera of this model starts with.
4. If the proxy must answer some requests itself or rewrite them, subclass `ProxyHooks` in
   `app/camera/drivers/base.py`. Every hook defaults to the normal pass-through, so only override what you need.
   The simulated camera's `proxy.py` is an example that answers every request locally.
5. Add your module's `DRIVER` to the tuple that builds `DRIVERS` in `app/camera/drivers/__init__.py`, and add
   its id to the `adapter_type` Literal in `app/api/schemas.py`. The add-camera form lists drivers from
   `GET /api/drivers`, so it offers the new one without changes.
6. Add tests next to `tests/test_drivers.py`. The consistency checks there run against every registered driver.

### Gwell / Yoosee A28b

The A28b is a cheap dual-lens Yoosee camera (Gwell firmware, "GWIPC"). Its ONVIF server on port 5000 is limited
and fragile, and the driver works around it:

- **Moves.** ContinuousMove runs the motor for one short burst; repeating it every 0.3 s keeps it moving. Stop,
  RelativeMove, AbsoluteMove, GetStatus, GetNodes and GetPresets close the connection, so they are never sent.
  A held arrow in Frigate becomes a repeat loop that ends on Stop or after 15 s. RelativeMove, which alignment
  and calibration need, is emulated: 1 unit is 25 s of ContinuousMove, pan first, then tilt.
- **Measured bursts.** On an A28b (firmware 46.00.x) one ContinuousMove moves the 640 px PTZ picture 26-40 px
  (4-6 %). The velocity makes no difference: 0.1, 0.3, 0.6 and 1.0 give the same burst, and a zero-velocity
  ContinuousMove right after does not cut it short. A call takes about 0.2 s when the motor is idle and
  0.6-0.7 s while it runs. Calls sent during a burst partly merge (2 calls give about 2 bursts, 4 calls 3-4).
- **Parser quirk.** The camera ignores the velocity when `PanTilt` declares its own XML namespace, which is how
  Frigate's ONVIF library writes it. The camera still answers 200, so it looks like a working move that never
  turns the motor. The driver builds every request with the namespaces on the envelope.
- **Presets** are stored in this app (virtual presets), not on the camera. Point the camera with Frigate's PTZ
  controls, then press *Save current view as preset* on the camera page. Frigate lists these presets through the
  proxy. Calling one moves the camera open loop from its dead-reckoned position, then fine alignment runs as usual.
- **Frigate support.** The proxy answers the requests Frigate needs before it enables pan/tilt (GetNodes,
  GetConfigurationOptions, GetStatus and others) and adds the default PTZ spaces to the camera's GetProfiles
  answer. It replaces the separate `onvif-shim` container: point Frigate at the proxy, not at the shim.
- **Stacked frames.** A dual-lens A28b sends both lenses in one frame, the fixed lens on top and the PTZ lens
  below (1920x2160 main, 864x976 sub). The driver keeps only the bottom half for vision. Single-lens frames (for
  example 864x488 on firmware 46.00.53, or 1280x720 on the 33.00.x units) are used whole.
- **Pictures.** ffmpeg and OpenCV fail to read these cameras over RTSP/TCP ("Nonmatching transport in server
  reply"), and the app reads RTSP over TCP. Let go2rtc (bundled with Frigate) read the camera and give the app
  either go2rtc's restream (`rtsp://FRIGATE-HOST:8554/CAMERA-NAME`) as the stream URL or, better, its frame URL
  (`http://FRIGATE-HOST:1984/api/frame.jpeg?src=CAMERA-NAME`) as the snapshot URL. Use a stream that runs all
  the time (for example an encoder's output): a go2rtc stream that only starts on demand can take more than 8 s
  to deliver its first frame. The stacked dual-lens stream needs the crop, which the driver does; a per-lens
  stream from an encoder is used whole. On firmware 46.00.53 the `onvif1` main stream does not decode at all,
  so use `onvif2`.

Frigate config for an A28b through the proxy (ffmpeg and go2rtc still talk to the camera directly):

```yaml
go2rtc:
  streams:
    garden: rtsp://admin:PASSWORD@192.0.2.30:554/onvif1   # onvif2 on firmware 46.00.53

cameras:
  garden:
    ffmpeg:
      inputs:
        - path: rtsp://127.0.0.1:8554/garden
          roles: [detect, record]
    onvif:
      host: 192.168.1.20      # the machine running PTZ Vision Proxy, not the camera
      port: 2003              # this camera's proxy port
      user: admin             # the camera does not check ONVIF credentials, but Frigate needs some
      password: PASSWORD
```

In the app, add the camera with the *Gwell / Yoosee A28b* type, ONVIF port 5000 and
`http://FRIGATE-HOST:1984/api/frame.jpeg?src=garden` as the snapshot URL.

Limits:

- Presets exist only in this app. Frigate cannot create or delete them (SetPreset and RemovePreset return a
  SOAP fault); use the camera page.
- The motor cannot move less than one burst, so moves are quantised. The smallest move is about 0.02 units
  (one burst). A smaller correction becomes one burst, or is skipped below half a burst.
- The position is dead-reckoned from the time the motor ran. It drifts with every move and is corrected when
  alignment lands on a preset. Bursts vary by about 20 %: after 9 bursts out and 9 back the view was about
  40 px off. Moves made outside this app and Frigate (for example in the Yoosee app) are not seen at all.
- Calibration on an A28b (640x360 PTZ picture through a go2rtc restream) measured 1324 px/unit pan and
  1106 px/unit tilt, a smallest step of 26 px pan and 22 px tilt, 50-65 px of gear slack and 1.4-4.8 px
  repeatability. Expect alignment to land within about 16 px.
- Calibration also measures the motion latency. Through an encoder's restream it is about 4.5 s, which is
  now the driver's default until the camera is calibrated. A slower picture path needs a new calibration.

### Gwell / Yoosee E27 bulb

A PTZ camera in a light bulb that screws into an E27 lamp socket, sold under names like "Yoosee E27 Wifi Bulb
Camera PTZ" (OEM Shenzhen Gwelltimes, no public model number). It runs the same Gwell ONVIF stack as the A28b on
port 5000 and reports Manufacturer `Technology`, Model `IPC`, HardwareId `Ver 2.1` and firmware `33.00.25`. It has
one lens. The driver `gwell_yoosee_e27` reuses the A28b driver: the same workarounds, the same proxy behaviour and
virtual presets. Only the motor timing differs.

Measured on one unit, on the 640x360 `onvif2` sub stream. Pixel figures are for that 640 px wide picture; on
the 1280x720 `onvif1` stream they roughly double.

- **Moves.** One ContinuousMove runs the motor for about 1 s. Calls during that second are ignored: two calls
  0.3 s apart move as far as one. So an emulated move sends one call per burst, each 0.2 s after the previous
  burst has ended (about 1.45 s apart with the 0.23-0.25 s round trip). A held arrow from Frigate still repeats
  every 0.3 s; the calls that land inside a burst cost nothing. 1 unit is 50 s of motor, so one burst is 0.02
  units.
- **Step size.** One burst moves about 75-78 px of pan and 64-72 px of tilt, about 12 % of the picture width.
  Calibration measured 3748-3885 px per unit of pan and 3185-3610 px per unit of tilt. Nothing smaller than one
  burst is possible.
- **Gear slack.** Pan slack is small (8-10 px). Tilt loses exactly one burst each time it changes direction: three
  moves up moved 0, +53 and +64 px, then three moves down moved -4, -97 and -66 px. Calibration does not always
  see this (one run reported no tilt slack), so the driver tells calibration that tilt has at least one burst of
  slack, and alignment adds it when tilt reverses.
- **Swinging.** The camera hangs from the socket and keeps swinging for a few seconds after a move. A camera
  added with this driver starts with *Settle: minimum wait* at 5 s instead of 0.8 s. Lower it in the camera's
  settings if the bulb sits firmly in its socket. The default only applies when the camera is added: a bulb
  added earlier, or with another camera type, keeps its own value, so set it to 5 s in its settings.
- **Motion latency.** Calibration measured 2.26 s through a go2rtc restream of the camera's stream. The driver
  assumes 2.5 s until calibration has run.

Precision: in tests with this app, a drift of one pan burst (70-78 px) was corrected to within 3.4-4.8 px in one
correction, 4 times out of 4. Tilt is coarser. Tilt errors below half a burst (about 30 px) are left alone, since
a whole burst would land further off, and the one-burst slack makes a tilt correction that reverses direction
less reliable than a pan correction.

The camera serves `onvif1` (H.264 1280x720) and `onvif2` (H.264 640x360) over RTSP, with PCMA audio at 16 kHz. As
with the A28b, let go2rtc read the camera and give the app go2rtc's restream or frame URL:

```yaml
go2rtc:
  streams:
    porch: rtsp://admin:PASSWORD@192.0.2.40:554/onvif2

cameras:
  porch:
    ffmpeg:
      inputs:
        - path: rtsp://127.0.0.1:8554/porch
          roles: [detect, record]
    onvif:
      host: 192.0.2.20        # the machine running PTZ Vision Proxy, not the camera
      port: 2005              # this camera's proxy port
      user: admin             # the camera does not check ONVIF credentials, but Frigate needs some
      password: PASSWORD
```

In the app, add the camera with the *Gwell Yoosee E27 bulb* type, ONVIF port 5000 and
`rtsp://192.0.2.20:8554/porch` as the stream URL, or `http://192.0.2.20:1984/api/frame.jpeg?src=porch` as the
snapshot URL. As on the A28b, presets exist only in this app, the position is dead-reckoned and drifts until
alignment corrects it, and moves come in whole bursts.

### XiongMai iCSee A28b

This A28b is a different camera from the Gwell one with the same label: a dual-lens XiongMai XM535 sold under the
iCSee app (ONVIF model `XM535_X6E-WEQ_8M`, firmware `V5.07.X02.000A07F3.10010.346532.S.ONVIF 21.06`). Its ONVIF
server on port 8899 is close to complete. Frigate accepts the camera directly, and the driver uses the generic
ONVIF client with a few changes:

- **Moves.** ContinuousMove runs the motor until Stop, and Stop works. RelativeMove does not: the camera closes the
  connection without moving and its ONVIF server stops answering for a few seconds. The driver never sends it.
  Alignment and calibration get an emulated RelativeMove instead: ContinuousMove at speed 0.5 for
  `|units| * 10` seconds, then Stop, pan first and then tilt. The shortest pulse is 0.1 s (0.01 units, about 20 px
  of pan and 28 px of tilt on a 640 px picture), so smaller corrections are rounded up to one pulse or skipped. A pulse never runs longer than 4 s, below the camera's
  `DefaultPTZTimeout` of 5 s; longer moves are split.
- **Presets** live on the camera, as with a Tapo. GetPresets, SetPreset, GotoPreset and RemovePreset work, through
  Frigate or the iCSee app. GotoPreset answers at once and the camera arrives about 5 s later. The delay before a
  move shows in the stream has not been measured; the driver assumes 2.5 s. If alignment after a preset recall
  starts before the camera moves, raise *Settle: minimum wait* in the camera's settings.
- **Proxy.** RelativeMove and AbsoluteMove from Frigate get a SOAP fault and are never forwarded. The proxy also
  removes the relative and absolute PTZ spaces from the GetConfigurationOptions, GetNodes and GetNode answers, so
  Frigate no longer lists `pt-r` (relative autotracking), `zoom-r` or `zoom-a` for this camera. Everything else is
  forwarded unchanged. A ContinuousMove, Stop or GotoPreset from Frigate first ends any emulated move the app is
  making, Stop included. Keep autotracking off for this camera all the same.
- **Stacked frames.** Both RTSP streams carry both lenses in one frame: the fixed lens on top and the PTZ lens
  below (2304x2592 on the main stream). The driver keeps only the bottom half for vision.

RTSP over TCP works, with the camera's ONVIF account:

```
rtsp://USER:PASS@CAMERA-IP:554/cam/realmonitor?channel=0&subtype=0   # main stream
rtsp://USER:PASS@CAMERA-IP:554/cam/realmonitor?channel=0&subtype=1   # sub stream
```

Frigate config for this camera through the proxy:

```yaml
cameras:
  yard:
    ffmpeg:
      inputs:
        - path: rtsp://admin:PASSWORD@192.0.2.30:554/cam/realmonitor?channel=0&subtype=0
          roles: [record]
        - path: rtsp://admin:PASSWORD@192.0.2.30:554/cam/realmonitor?channel=0&subtype=1
          roles: [detect]
    onvif:
      host: 192.0.2.20        # the machine running PTZ Vision Proxy, not the camera
      port: 2004              # this camera's proxy port
      user: admin             # the camera's ONVIF account
      password: PASSWORD
```

In the app, add the camera with the *XiongMai iCSee A28b* type, ONVIF port 8899 and the main stream above (or a
go2rtc frame URL as the snapshot URL).

Limits:

- The camera has no zoom lens, but it advertises zoom and focus. Frigate shows zoom controls that do nothing
  useful.
- GetStatus always reports x=-1, y=-1 and IDLE. It is not a position, so the driver does not use it.
- The lens is wide-angle. After a large tilt, near and far objects shift by different amounts, so landmarks can
  disagree and an in-place correction of a large drift fails. Recalling the preset first works: the camera's own
  GotoPreset lands within about 4 px, and alignment corrects from there.

## Quick start (no camera needed)

You need [Docker](https://docs.docker.com/get-docker/) with Compose.

```bash
git clone https://github.com/GFaller98/ptz-vision-proxy.git
cd ptz-vision-proxy
cp .env.example .env
```

Edit `.env` and set at least these three values (see [Configuration](#configuration)):

```bash
# generate the encryption key
docker run --rm python:3.12-slim sh -c "pip install -q cryptography && python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'"
```

- `MASTER_ENCRYPTION_KEY` — the key printed above
- `ADMIN_PASSWORD` — at least 12 characters
- `ADMIN_SESSION_SECRET` — any long random string (at least 24 characters)

Then start it:

```bash
docker compose up -d --build
```

Open <http://localhost:8080>, sign in, click **Add camera** and tick **Use a simulated camera**. The simulator is
enabled by `ENABLE_SIMULATION=true` in `.env.example`; set it to `false` once you use real cameras.

## Installation with a real camera

### 1. Prepare the camera

- **Tapo:** in the Tapo app, open *Camera settings → Advanced settings → Camera Account* and create a username and
  password. This account is used for both ONVIF (port **2020**) and RTSP.
- **Gwell / Yoosee A28b:** make sure RTSP/ONVIF ("NVR connection") is enabled in the Yoosee app; a factory reset
  turns it off. ONVIF listens on port **5000**. See [Gwell / Yoosee A28b](#gwell--yoosee-a28b) for streams.
- **Gwell / Yoosee E27 bulb:** as for the A28b. See [Gwell / Yoosee E27 bulb](#gwell--yoosee-e27-bulb).
- **XiongMai iCSee A28b:** use the camera account from the iCSee app. ONVIF listens on port **8899**. See
  [XiongMai iCSee A28b](#xiongmai-icsee-a28b) for streams.
- Create the presets you want (in the Tapo app or Frigate). A Gwell camera has none: you save them in this app
  after adding the camera.
- Give the camera a fixed IP address (DHCP reservation in your router).

### 2. Add the camera

Open the web interface and click **Add camera**:

| Field | What to enter |
| --- | --- |
| Camera type | The driver: *TP-Link Tapo*, *Gwell / Yoosee A28b*, *Gwell Yoosee E27 bulb* or *XiongMai iCSee A28b*. The ONVIF port follows it. |
| Camera IP address / ONVIF port | The camera's IP, port `2020` for Tapo, `5000` for Gwell, `8899` for XiongMai. |
| Username / Password | The camera account from step 1. |
| RTSP stream URL | `rtsp://USER:PASS@CAMERA-IP:554/stream1` (main, high-resolution stream). |
| Snapshot URL (optional, recommended) | If Frigate's go2rtc already restreams the camera: `http://FRIGATE-HOST:1984/api/frame.jpeg?src=CAMERA-NAME`. Pictures then take a fraction of a second and no extra connection to the camera is opened. |
| Proxy port | The port Frigate will use for this camera, one per camera, in the published range (2000–2009 by default). |

Press **Test connection**, then **Save camera**.

### 3. Follow the checklist on the camera page

1. **Calibration.** Pick a preset that shows a detailed, still scene and press *Calibrate now* (1–4 minutes). Then
   press *Use recommended … px* to set the tolerance.
2. **Presets.** For each preset, choose *Set up*, point the camera exactly where you want it with the arrow buttons,
   and press *Save this view*. Check the suggested landmarks, click one or two more fixed objects if you like, and use
   *Ignore areas* for trees, sky or a busy street.
3. **Night.** At night (lamps or infrared), go to the preset, use the arrows to put the view on the exact spot, and
   press *Add view for the current lighting*. The line-up screen overlays the saved view so you can confirm it sits
   exactly on top. Alternatively, let the app collect suggested views and approve them later.
4. **Test.** Use *Go + align* and *Check without moving*. The home page also shows each camera's live offset and a
   *Correct now* button when it has drifted.

### 4. Point Frigate at the proxy

Copy the YAML shown in step 4 of the camera page into your Frigate config. Only the `onvif` section changes; keep
your existing `ffmpeg`/`detect` settings, which still talk to the camera directly:

```yaml
cameras:
  front_yard:
    onvif:
      host: 192.168.1.20      # the machine running PTZ Vision Proxy, not the camera
      port: 2000              # this camera's proxy port
      user: CAMERA-USER       # the camera's own ONVIF account
      password: CAMERA-PASSWORD
```

Restart Frigate. Presets called from Frigate's UI or API are now fine-aligned automatically, and the camera page's
activity log shows every alignment. To turn alignment off for one preset, untick *Fine-align when Frigate selects
this preset*; Frigate's requests then pass straight through.

## Configuration

### Environment variables (`.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `MASTER_ENCRYPTION_KEY` | — (required) | Fernet key that encrypts camera passwords and URLs in the database. **Back it up**: without it the stored camera credentials cannot be read. |
| `ADMIN_USERNAME` | `admin` | Web interface user name. |
| `ADMIN_PASSWORD` | — (required, ≥ 12 chars) | Web interface password. |
| `ADMIN_SESSION_SECRET` | — (required, ≥ 24 chars) | Signs the login cookie. Changing it signs everyone out. |
| `ENABLE_SIMULATION` | `false` | Allows adding simulated cameras. |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING` or `ERROR`. |
| `DATABASE_URL` | `sqlite:////data/ptzvision.db` | SQLite database location inside the container. |
| `REFERENCES_DIR` | `/references` | Where saved views (JPEG) are stored. |
| `LOG_DIR` | `/logs` | Where the JSON-lines log file is written. |

### Ports and volumes

| Item | Purpose |
| --- | --- |
| `8080` | Web interface. Change the left side of the mapping in `docker-compose.yml` if it's taken. |
| `2000–2009` | ONVIF proxy ports for Frigate, one per camera. Left and right side must be identical, because the app tells Frigate the port it listens on. Widen the range for more than ten cameras. |
| `./data` | SQLite database (cameras, presets, calibration, activity). |
| `./references` | Saved views. |
| `./logs` | `ptz-vision-proxy.jsonl` log file. |

### Per-camera settings (camera page → *Settings*)

| Setting | Default | What it does |
| --- | --- | --- |
| Tolerance (px) | 6 | Alignment stops when the view is this close to the saved spot. Calibration recommends a value based on the measured motor precision. |
| Safety limit (% of width) | 15 % | The view may never be moved further than this from the saved spot. |
| Max corrections | 8 | Correction moves per alignment before giving up. |
| Step gain | 0.75 | Fraction of the measured error corrected per move. Lower is slower but steadier. |
| Settle: minimum wait (s) | 0.8 | Minimum wait after a move before the picture is trusted. A driver can start new cameras with a longer wait (5 s for the swinging E27 bulb). |
| Settle: give up after (s) | 10 | Maximum wait for the picture to become still and sharp again. |
| Consistent taps | off | Turns a short tap on Frigate's arrows into one fixed-size move. |
| Tap step (px) / Tap window (ms) | 40 / 250 | Size of that move, and how short a press counts as a tap. |

## Deploying to a home-lab server

The plain `docker compose up -d --build` from the quick start works on any Docker host. If you build on a Windows PC
and run on a separate server managed by [Dockge](https://github.com/louislam/dockge), without a registry,
`scripts/push-image-to-server.ps1` automates it: it builds the image, copies it over SSH, restarts the stack, checks
that the new version answers on `/api/health`, and rolls back by itself if it doesn't.

**Once, on the server (Dockge):**

1. Create a stack named `ptz-vision-proxy`. Paste `deploy/compose.yml` into the compose editor and
   `deploy/.env.example` into the .env editor, then fill in the .env. When moving from another machine, copy
   `MASTER_ENCRYPTION_KEY`, `ADMIN_USERNAME`, `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` from that machine's `.env`:
   the camera passwords in the database are encrypted with that key.
2. **Save without deploying** (the image is not on the server yet).
3. `sudo chmod 600 /opt/stacks/ptz-vision-proxy/.env` (adjust to your Dockge stacks folder).

**On the PC (PowerShell, in the project folder):** optionally save your server details in `deploy.local.psd1`
(ignored by git) so you don't have to type them every time:

```powershell
@{
    RemoteHost           = "192.168.1.50"
    RemoteUser           = "me"
    RemoteStackDirectory = "/opt/stacks/ptz-vision-proxy"
    # KeyFilePath        = "C:\Users\me\.ssh\id_ed25519"   # default: ~\.ssh\id_ed25519
    # Platform           = "linux/arm64"                    # for a Raspberry Pi
}
```

Then:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\push-image-to-server.ps1 -CopyData   # first time: also moves data\ and references\ (stops the local app)
powershell -ExecutionPolicy Bypass -File .\scripts\push-image-to-server.ps1             # every later update
powershell -ExecutionPolicy Bypass -File .\scripts\push-image-to-server.ps1 -Rollback   # back to the version before (run again to undo)
```

Every option can also be given on the command line (`-RemoteHost`, `-RemoteUser`, `-RemoteStackDirectory`,
`-KeyFilePath`, `-Platform`). `sudo` asks for your server password in the same window. `-CopyData` refuses to
overwrite a stack that already has a database. Before every update the database is copied to `data/backups/` on the
server (the last 10 are kept).

Afterwards, open `http://SERVER-IP:8080`, copy the Frigate YAML from the camera page again (it now names the server)
and restart Frigate.

## Security

- The web interface and the proxy ports are meant for your **local network only**. Don't expose them to the
  internet; use a VPN for remote access.
- The proxy does not add or remove authentication: the camera itself still checks the ONVIF credentials Frigate
  sends.
- Camera passwords and stream URLs are stored encrypted with `MASTER_ENCRYPTION_KEY`. Keep `.env` private
  (`chmod 600`) and never commit it; `.gitignore` already excludes it, along with `data/`, `references/` and `logs/`,
  which contain pictures of your property.
- The provided compose files run the container as an unprivileged user; `deploy/compose.yml` additionally uses a
  read-only filesystem with all capabilities dropped.

Found a vulnerability? Please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Known limitations

- Alignment corrects the small misses of a preset recall. If the camera lands far from the saved view (more than
  roughly 5 % of the frame width), matching can fail with "landmarks disagree"; the app then sends the camera back
  to the preset instead of guessing.
- Scenes that are mostly sky, plain walls or moving foliage give the matcher little to work with. Use landmarks on
  fixed objects and *Ignore areas* for the rest.
- One instance should drive a camera at a time; don't run two copies against the same cameras.

## Development

There is no local Python requirement; everything runs in Docker:

```bash
docker build --target dev -t ptz-vision-proxy:dev .
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev pytest -q
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev ruff check app tests
```

The tests use the simulated camera to check that alignment converges, and that a wrong-direction calibration is
caught and reverted instead of overshooting.

The release number lives in `app/__init__.py` (`__version__`) and `pyproject.toml` (a test keeps them equal). It is
shown in the page footer and returned by `GET /api/health` as `app_version`; `version` there is the image build id.

| Path | What it does |
| --- | --- |
| `app/proxy/passthrough.py` | Per-camera ONVIF pass-through; intercepts `GotoPreset`, tap nudge |
| `app/control/calibration.py` | Measures direction, scale, backlash, min step, on-screen clock |
| `app/control/aligner.py` | Correction loop with all safety rules |
| `app/control/references.py` | Saved views and landmarks |
| `app/vision/` | Structure image, matching, landmark grading, lighting |
| `app/camera/` | Client protocol, persistent RTSP reader, generic ONVIF client and SOAP helpers |
| `app/camera/drivers/` | One driver per camera family (Tapo, simulator); see [Camera drivers](#camera-drivers) |
| `app/api/routes.py`, `app/static/` | Web API and interface |
| `scripts/render-demo-gif.py` | Renders `docs/how-it-works.gif` from a simulated run |

Contributions are welcome: open an issue describing the camera and the problem, or a pull request with tests.

## License

[MIT](LICENSE) — free to use, modify and distribute, including commercially.

---

Envisioned by [GFaller.dev](mailto:contato@gfaller.dev).
