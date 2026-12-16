# PTZ Vision Proxy

**Visual snap-back for cheap PTZ cameras.** Affordable pan/tilt cameras (TP-Link Tapo, Yoosee, iCSee and similar)
never return to a preset at exactly the same spot: every recall lands a few pixels off, and the error is different
each time. PTZ Vision Proxy sits between [Frigate](https://frigate.video) and the camera. When a preset is called,
it compares the live picture with a view you saved and nudges the camera until the two match, in daylight, at night
under street lamps, and in infrared.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.12](https://img.shields.io/badge/python-3.12-blue.svg)
![React 19](https://img.shields.io/badge/web-React%2019-61DAFB.svg)
![Docker](https://img.shields.io/badge/runs%20in-Docker-2496ED.svg)
![Frigate](https://img.shields.io/badge/works%20with-Frigate-1f6feb.svg)

![Walkthrough of the web app on the built-in simulator: the dashboard, a camera page, adding a landmark in the preset studio, painting dead zones and ignoring the clock, saving an infrared view, a Go + align that matches the infrared view at 0.7 px, and the compare dialog](docs/walkthrough.gif)

*The web app on its built-in simulated camera: dashboard, camera page, a new landmark, dead zones over the trees,
the clock ignored, an infrared view saved (3 of 3 lighting states covered), Go + align matched on "Night
(infrared)" at 0.7 px, and the compare dialog for a camera that drifted.*

## Contents

- [How it works](#how-it-works)
- [Features](#features)
  - [Dashboard and live alignment](#dashboard-and-live-alignment)
  - [Add a camera with detection](#add-a-camera-with-detection)
  - [Camera page](#camera-page)
  - [Preset studio](#preset-studio)
  - [Compare with the saved view](#compare-with-the-saved-view)
  - [Activity](#activity)
  - [Per-camera settings](#per-camera-settings)
  - [Everything else](#everything-else)
- [Supported cameras](#supported-cameras)
  - [Tested hardware](#tested-hardware)
  - [Camera drivers](#camera-drivers)
- [Quick start (no camera needed)](#quick-start-no-camera-needed)
- [Installation with a real camera](#installation-with-a-real-camera)
- [Frigate setup](#frigate-setup)
- [Configuration](#configuration)
- [Deploying to a home-lab server](#deploying-to-a-home-lab-server)
- [Development](#development)
- [Adding a camera driver](#adding-a-camera-driver)
- [Security](#security)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [License and credits](#license-and-credits)

## How it works

```
Frigate ──ONVIF──▶ PTZ Vision Proxy ──ONVIF──▶ camera
                         │ GotoPreset? → let it through, then look at the picture and correct
                         └ everything else (manual pan/tilt, status, profiles…) → passed straight through
```

Frigate talks to the proxy exactly as it would talk to the camera, with the camera's own username and password.
Every request goes through unchanged, so manual pan/tilt, autotracking and presets keep working. When the request
is `GotoPreset`, the proxy waits for the camera to stop, grabs a picture, finds the landmarks you marked on the
saved view and measures the offset. It then sends small corrective moves until the view is within tolerance.
Presets called from Frigate's UI and from its API are both covered (Frigate's UI preset buttons do not go through
MQTT, so an ONVIF proxy is the only reliable hook).

![How it works: Frigate calls a preset, the camera stops 20.6 px off the saved view, PTZ Vision Proxy finds the landmarks with machine vision and aligns the camera to within 1.7 px after two corrections](docs/how-it-works.gif)

*A real run of the app's calibration and correction code on the simulated camera: the preset recall misses by
20.6 px, the proxy matches the live picture to the saved view and aligns it to within 1.7 px after two corrections.
Rendered by [`scripts/render-demo-gif.py`](scripts/render-demo-gif.py); only the frames between moves are
interpolated.*

Before the first alignment, **calibration** makes about 30 small test moves (a few minutes, longer when pictures arrive late). It measures which way
the motors move the picture (upside-down and "mixed" mountings are detected), how many pixels one unit moves, the
gear slack, the smallest possible step, how repeatable the motor is and how long a move takes to show in the
pictures. An axis parked against an end stop is measured in the other direction. When calibration ends, fails or is
stopped, the camera moves back to where it started and checks that against the first picture (if Frigate takes
the camera over, it sends no move back). The correction loop
uses those numbers and a few safety rules:

- It stops as soon as the view is within the tolerance.
- It never moves the view further than the safety limit from the saved spot.
- If the error grows, it lowers the gain. If that keeps happening, it sends the camera back to the preset.
- It never moves when the picture does not match a saved view.

Matching uses edge structure rather than colour or brightness, so the same landmarks work by day, under lamps and
in infrared.

## Features

All screenshots come from the built-in simulator (`ENABLE_SIMULATION=true`), so you can reproduce them without a
camera.

### Dashboard and live alignment

[![Dashboard with three simulated cameras on proxy ports 2000 to 2002: Front gate on target at 1.3 px, Garden off target at 56.1 px with Correct now and Compare buttons, Porch on target at 2.5 px](docs/screenshots/dashboard.png)](docs/screenshots/dashboard.png)

The home page measures how far each camera is from its preset right now. Each card shows the distance against the
tolerance, the horizontal and vertical offset, the calibration state, how many presets are ready, the Frigate
port and which lighting states (day, lamps, infrared) have a saved view. Filter by *All*, *Needs attention* or
*Moving*. The picture refresh menu (*Live*, *Auto*, every 5, 10 or 30 s, or *Paused*) controls how the cards
update; *Auto* fetches a picture every 5 s with a snapshot URL and every 10 s over RTSP. *Live* plays video for
cameras whose snapshot URL is go2rtc's `frame.jpeg`: the app relays go2rtc's stream as it is, without
transcoding, and the menu only lists *Live* when at least one camera has such a URL. The camera page and the
preset studio play live video for those cameras too.

On page load each card shows the last picture the server kept, dimmed and labelled, until a live one arrives.
A card keeps its last alignment answer while it checks again or after a failed check, and says how old it is.
Hover a camera in the sidebar for a short summary of its card.

When a camera has drifted, **Correct now** nudges it back from where it is. When it is too far off to correct in
place, **Re-send to preset** recalls the preset and aligns again. **Compare** opens the
[compare dialog](#compare-with-the-saved-view).

| Light theme | Phone |
| --- | --- |
| [![The same dashboard in the light theme](docs/screenshots/dashboard-light.png)](docs/screenshots/dashboard-light.png) | [![Dashboard on a 390 px wide phone screen, Needs attention filter showing the off-target Garden card with Correct now](docs/screenshots/mobile-dashboard.png)](docs/screenshots/mobile-dashboard.png) |
| Set the theme in the sidebar, or let it follow the system. | The layout works on a phone. Here the *Needs attention* filter shows only the camera that drifted. |

### Add a camera with detection

| Detection result | Model list |
| --- | --- |
| [![Add-camera dialog after Detect on 192.0.2.32: Technology IPC firmware 46.00.53, a Strong match card for the Gwell A28b and a Likely match card for the Gwell E27 bulb with the fields that matched](docs/screenshots/add-camera.png)](docs/screenshots/add-camera.png) | [![Model combobox open with a Detected group (Gwell A28b strong match, Gwell E27 likely match), then TP-Link and XiongMai groups with Tested badges](docs/screenshots/add-camera-models.png)](docs/screenshots/add-camera-models.png) |
| Type the address and press **Detect**. The app asks the camera who it is and lists the models that fit, with what matched. | Or search the model list by brand or model (*tapo*, *icsee*, *xm535*, *bulb*). Detected models come first. |

Detection checks the ONVIF ports of the known models (2020, 5000, 8899) and the common ones (80, 8000, 8080) on
that one address. It asks without credentials first (Gwell cameras answer) and then with the camera account if
you typed one. Pick a result and the form fills in the ONVIF port, stream path and setup hints; anything you typed
yourself stays. The detection result in the screenshot comes from the app's own detection code run against the
Gwell A28b test fixture, since the simulator has no ONVIF server to probe.

### Camera page

[![Front gate camera page: status chips for Online, Calibrated and Frigate port 2000 above the Overview, Activity and Settings tabs; the live picture with a pan/tilt pad and a 1.3 px offset chip; the Front, Side and Workshop preset cards; a side rail with the last alignment, the simulator controls and the calibration precision and tolerance](docs/screenshots/camera.png)](docs/screenshots/camera.png)

The live picture has a pan/tilt pad with three step sizes (S, M, L) and a chip with the current offset from the
nearest preset. Below it, one card per preset shows whether it is ready, how the last alignment went and which
lighting states it covers. The side rail holds:

- **Alignment**: the last result, with a details list of every step.
- **Simulator** (simulated cameras only): switch between *Day*, *Lamps* and *Infrared*, and flip the mounting.
- **Calibration**: the measured precision, the tolerance in use and a recommended tolerance (*Use recommended*).
  *Measured details* lists the scale, slack, smallest step and motion latency.
- **Frigate**: the proxy port and the `onvif` YAML to paste into Frigate (*Copy YAML*).

The camera page also has an *Activity* tab and a *Settings* tab.

### Preset studio

The studio is where you teach the app what a preset should look like. It has three tabs: *Views*, *Landmarks* and
*Test*. The canvas can show the live picture or the saved view for each lighting state (*Day*, *Lamps*,
*Infrared*). Keyboard shortcuts: `V` select, `L` landmark tool, `D` dead-zone brush, `S` save this view, `?`
lists them all.

**Landmarks.** Click a fixed object (a post, a sign, a house number, a corner). The app picks the area around it
and grades it green, yellow or red with a reason. Drag a box to move it or pull a corner to resize it; the grade
updates on release. It rejects repeating patterns, plain areas, the on-screen clock and things that move between
two frames, such as leaves. *Suggest* proposes landmarks for you.

[![Preset studio, Landmarks tab: the House number landmark selected with four resize handles and its tooltip "House number, Good, Distinctive fixed detail"; four landmarks listed, three Good and one Usable](docs/screenshots/studio-landmarks.png)](docs/screenshots/studio-landmarks.png)

**Dead zones and the clock.** Paint over trees, sky, a TV or a busy street so they are never used for matching.
Alt or right-click erases. Calibration finds the on-screen clock and pre-marks its cells; *Ignore the clock* excludes
them with one click.

[![Dead-zone brush active: red hatched cells over the trees, violet hatched cells over the clock and text marked by calibration, Clock ignored, 25 cells](docs/screenshots/studio-dead-zones.png)](docs/screenshots/studio-dead-zones.png)

**Saved views per lighting state.** Saved views are grouped in three lighting states: *Daylight*, *Night (lamps)*
in colour and *Night (infrared)* in greyscale. *Save this view* stores the picture in the state the camera is in
now. To store it in another state (a night lit well enough to look like day, for example), click that state's
row first, or use the *+* in the row. Alignment tries the samples of the current state first, then the others. When a state has no sample yet, or
the lighting is new, the app keeps the picture as a suggested sample for you to approve. Each state shows how many
landmarks are usable in that lighting and how alignments went. A sample in the wrong state can be moved with its
menu (*Move to*).

| Night (lamps) | Night (infrared) |
| --- | --- |
| [![Views tab of the Front preset with the saved Night (lamps) sample on the canvas: a dim, colour picture with the landmarks and the clock cells; one sample each for Daylight, Night (lamps) and Night (infrared), 3 of 3 covered](docs/screenshots/studio-lighting-lamps.png)](docs/screenshots/studio-lighting-lamps.png) | [![Views tab with one saved sample each for Daylight, Night (lamps) and Night (infrared), 3 of 3 covered; the infrared sample is shown greyscale on the canvas with landmarks and dead zones](docs/screenshots/studio-lighting-infrared.png)](docs/screenshots/studio-lighting-infrared.png) |
| Under lamps the picture keeps its colour but loses contrast. | In infrared the camera sends greyscale. The same landmarks are used in both. |

**Live against saved.** The *Compare* slider blends the live picture with a saved view (onion skin), so you can
see a drift with your own eyes before you correct it.

[![Onion skin on the Garden camera: live picture blended 50 percent with the saved Daylight view; the doubled fence and house number show a 56 px offset; Night (lamps) is Missing](docs/screenshots/studio-compare.png)](docs/screenshots/studio-compare.png)

**Test.** *Go + align* sends the camera to the preset and corrects it. *Check* measures the live view without
moving. Each result shows the distance, the offset per axis, the confidence and which saved view matched.

[![Test tab: a Go + align result aligned to 4.0 px after one correction and a Check result on target at 5.2 px, both matched Daylight](docs/screenshots/studio-test.png)](docs/screenshots/studio-test.png)

At night, if the app cannot place a new picture confidently, it asks you to check the alignment: drag the ghost of
a saved sample until it sits on the picture (arrow keys move it 1 px).

### Compare with the saved view

[![Compare dialog for Garden: the saved Front view blended over a live picture, landmark boxes found and where they should be, a yellow correction arrow, offset -56.1 px, distance 56.1 px against a 6 px tolerance, matched Daylight, with Check again and Go + align buttons](docs/screenshots/compare.png)](docs/screenshots/compare.png)

The compare dialog, opened from a dashboard card, lays the saved view over a picture taken now. *Fade* blends them
and *Difference* highlights what changed; *Shift by the offset* lines them up to check the measurement. Landmark
boxes show where each landmark was found and where it should be, and an arrow shows the correction. From here you
can *Check again*, *Go + align* or open the studio.

### Activity

[![Activity feed, newest first: alignments such as "Aligned to within 2.3 px after 2 correction(s)" for the Porch, Garden and Front gate presets, and info events such as "Saved reference Night (lamps)" for Porch, Workshop](docs/screenshots/activity.png)](docs/screenshots/activity.png)

Every calibration, alignment, saved view and new lighting state is recorded with the camera, the preset and the
measured error. Filter by camera, or show only warnings and errors. Each camera page has the same feed for that
camera.

### Per-camera settings

[![Front gate settings tab with the Alignment section (tolerance 6 px, safety limit 15 percent, an Advanced toggle) and the Manual control from Frigate section (consistent taps off, tap step 40 px, tap window 250 ms)](docs/screenshots/settings.png)](docs/screenshots/settings.png)

The *Settings* tab of a camera covers alignment (tolerance, safety limit and, under *Advanced*, max corrections,
step gain and settle times), manual control from Frigate (consistent taps) and the camera connection. Each field
shows its allowed range. See [Per-camera settings reference](#per-camera-settings-reference) for the defaults.

### Everything else

- **Consistent taps (optional).** A short tap on Frigate's arrows becomes one fixed-size move instead of a move
  whose length depends on network delay. Holding an arrow still moves normally.
- **Virtual presets.** Cameras without presets of their own (Gwell) get presets stored in the app. Frigate lists
  and calls them through the proxy like real ones.
- **Built-in simulator.** A simulated PTZ camera with imprecise motors, gear slack, an upside-down mount, a
  timestamp overlay, wind-blown trees and three lighting modes, so you can try the whole app without hardware.
- **Encrypted credentials.** Camera passwords and stream URLs are stored encrypted (Fernet) in a local SQLite file.

[![Sign-in page with the PTZ Vision Proxy logo, a username and password form and the footer "PTZ Vision Proxy v2.0.0, Envisioned by GFaller.dev"](docs/screenshots/login.png)](docs/screenshots/login.png)

## Supported cameras

Each tested model has its own guide in [docs/cameras](docs/cameras/README.md): how to recognise it, what its ONVIF
server does, which picture source to use, measured behaviour, setup in the app and in Frigate, limits and
troubleshooting.

| Model | Driver id | ONVIF port | Presets | Moves | Expected precision | Guide |
| --- | --- | --- | --- | --- | --- | --- |
| TP-Link Tapo TC40, C500 | `tplink_tapo` | 2020 | On the camera | Native RelativeMove | Calibration recommends the tolerance (default 6 px) | [tplink-tapo.md](docs/cameras/tplink-tapo.md) |
| Gwell / Yoosee A28b (firmware 46.00.x) | `gwell_yoosee_a28b` | 5000 | In the app | Emulated, fixed bursts | About 16 px at 640 px wide | [gwell-yoosee-a28b.md](docs/cameras/gwell-yoosee-a28b.md) |
| Gwell / Yoosee E27 bulb (firmware 33.00.x) | `gwell_yoosee_e27` | 5000 | In the app | Emulated, 1 s bursts | Pan within 3.4-4.8 px of a one-burst drift; tilt coarser | [gwell-yoosee-e27.md](docs/cameras/gwell-yoosee-e27.md) |
| XiongMai iCSee A28b (XM535) | `xiongmai_icsee_a28b` | 8899 | On the camera | Emulated, timed pulses | About 26-29 px at 640 px wide | [xiongmai-icsee-a28b.md](docs/cameras/xiongmai-icsee-a28b.md) |
| Other ONVIF camera with RelativeMove | `tplink_tapo` (*Other ONVIF camera*) | Camera's own | On the camera | Native RelativeMove | Untested | [Other ONVIF cameras](docs/cameras/tplink-tapo.md#other-onvif-cameras) |

Precision is the distance between the saved view and where alignment stopped, in pixels of the picture the app
reads. The figures come from calibration and alignment runs on one or two units of each model.

### Tested hardware

| Component | Tested with | Notes |
| --- | --- | --- |
| Camera | TP-Link Tapo TC40, Tapo C500 | ONVIF port 2020, `stream1` RTSP. |
| Camera | Gwell / Yoosee A28b (firmware 46.00.x) | ONVIF port 5000, PTZ lens read at 640x360 through a go2rtc restream. |
| Camera | Gwell / Yoosee E27 bulb (firmware 33.00.25) | ONVIF port 5000, `onvif2` (640x360) read through a go2rtc restream. |
| Camera | XiongMai iCSee A28b (XM535, firmware V5.07.X02, ONVIF 21.06) | ONVIF port 8899, PTZ lens read at 640x360 through a go2rtc restream. |
| NVR | Frigate (latest stable release, December 2026) | Cameras configured with `onvif:` pointing at the proxy. |
| Host | Docker on a Linux x86-64 home-lab server; Docker Desktop on Windows 11 | `linux/arm64` (Raspberry Pi) images can be built but have not been tested. |

**Other cameras.** Any ONVIF camera that supports `RelativeMove` and offers an RTSP stream (or an HTTP snapshot
URL) should work, because the app measures the camera's behaviour instead of assuming it. Pick *Other ONVIF
camera* in the add-camera dialog. Reports for other cameras are welcome.

The delay before a move shows in the pictures depends on the path between the camera and the app. Seen so far:
1.1-1.8 s on a Tapo `stream1`, 2-4 s through go2rtc reading the camera directly, and 4.5-7 s through a go2rtc
restream of an ffmpeg re-encoder. Calibration measures it per camera, so recalibrate after you change the picture
source. [Picking a picture source](docs/cameras/README.md#picking-a-picture-source) compares the options.

### Camera drivers

Camera-specific code lives in drivers under `app/camera/drivers/`, one folder per vendor and model family. Each
camera row stores its driver id in the `adapter_type` column.

| Driver id | Camera |
| --- | --- |
| `tplink_tapo` | TP-Link Tapo over ONVIF, and other cameras that behave like one. The default. Cameras saved as `onvif` by earlier versions use this driver. |
| `gwell_yoosee_a28b` | Gwell / Yoosee A28b, and single-lens Yoosee units with the same Gwell ONVIF stack. |
| `gwell_yoosee_e27` | Gwell / Yoosee E27 lamp-socket PTZ bulb. |
| `xiongmai_icsee_a28b` | XiongMai XM535 sold as iCSee A28b (dual lens). |
| `simulation` | Built-in simulated camera. Only offered when `ENABLE_SIMULATION=true`. |

`GET /api/drivers` lists the drivers this server offers, with their default ONVIF port and capabilities. The
camera catalog, `app/camera/catalog.json`, maps the models people buy to these drivers: names and search aliases,
ONVIF ports, the `GetDeviceInformation` fingerprint that detection matches, RTSP paths and setup hints.
`GET /api/catalog` serves it and `POST /api/cameras/detect` runs detection.

#### TP-Link Tapo

Native ONVIF on port 2020 with `RelativeMove`, presets on the camera and `stream1`/`stream2` over RTSP. The driver
sets the motion latency and treats the camera's refusal of moves of 0.01 units or less as "too small". Measured
at 1920 px wide: about 4,500 px per unit of pan and 1,300 of tilt, moves below 0.01 units refused, noticeable
tilt slack.
The Tapo fingerprint in the catalog is not confirmed on hardware yet. Full guide:
[docs/cameras/tplink-tapo.md](docs/cameras/tplink-tapo.md).

#### Gwell / Yoosee A28b

ONVIF on port 5000 (Manufacturer `Technology`, Model `IPC`, HardwareId `Ver 2.1`). One `ContinuousMove` gives a
fixed burst of 26-40 px on a 640 px picture whatever the velocity, so the driver emulates `RelativeMove` with
bursts and keeps presets in the app. Calibration measured about 1324 px/unit pan and 1106 tilt, a 22-26 px step
and 25-65 px of slack; alignment lands within about 16 px. The app cannot read these cameras over RTSP/TCP, so
use a go2rtc restream or frame URL. Full guide: [docs/cameras/gwell-yoosee-a28b.md](docs/cameras/gwell-yoosee-a28b.md).

#### Gwell / Yoosee E27 bulb

A PTZ camera that screws into an E27 lamp socket. Same Gwell stack and identity as the A28b, firmware 33.00.25,
one lens (`onvif1` 1280x720, `onvif2` 640x360). A burst lasts about 1 s and moves 75-78 px of pan or 64-72 px of
tilt; tilt loses one burst on each direction change, and the bulb swings for about 5 s after a move, so new
cameras start with a 5 s settle wait. A one-burst pan drift was corrected to 3.4-4.8 px, 4 times out of 4. Full
guide: [docs/cameras/gwell-yoosee-e27.md](docs/cameras/gwell-yoosee-e27.md).

#### XiongMai iCSee A28b

A dual-lens XiongMai XM535 (Model `XM535_X6E-WEQ_8M`) on ONVIF port 8899 with WS-Security. `ContinuousMove` and
`Stop` work; `RelativeMove` closes the connection and stalls the ONVIF server, so the driver never sends it and
emulates it with timed pulses (pan 20 px at 0.1 s). Presets live on the camera and its own `GotoPreset` lands
within about 4 px. RTSP serves both lenses stacked in one 2304x2592 frame; the driver keeps the PTZ lens. Keep
Frigate autotracking off. Full guide: [docs/cameras/xiongmai-icsee-a28b.md](docs/cameras/xiongmai-icsee-a28b.md).

## Quick start (no camera needed)

You need [Docker](https://docs.docker.com/get-docker/) with Compose.

```bash
git clone https://github.com/GFaller98/ptz-vision-proxy.git
cd ptz-vision-proxy
cp .env.example .env
```

Generate an encryption key:

```bash
docker run --rm python:3.12-slim sh -c "pip install -q cryptography && python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'"
```

Edit `.env` and set at least these three values (see [Configuration](#configuration)):

- `MASTER_ENCRYPTION_KEY`: the key printed above.
- `ADMIN_PASSWORD`: at least 12 characters.
- `ADMIN_SESSION_SECRET`: any random string of at least 24 characters.

Then start it:

```bash
docker compose up -d --build
```

Open <http://localhost:8080>, sign in and click **Try a simulated camera** (or **Add camera** and pick *Simulated
camera* in the model list). `.env.example` sets `ENABLE_SIMULATION=true`; set it to `false` once you use real
cameras.

On the simulated camera, try this:

1. In the *Calibration* card on the camera page, press *Start calibration* and wait for it to finish.
2. Open a preset's studio, press *Save this view* (`S`) and add a landmark (`L`).
3. In the *Simulator* card, switch to *Infrared* and save the view again. The preset now covers two lighting
   states.
4. Run *Go + align* in the studio's *Test* tab.

## Installation with a real camera

### 1. Prepare the camera

- **Tapo:** in the Tapo app, open *Camera settings → Advanced settings → Camera Account* and create a username and
  password. This account is used for both ONVIF (port 2020) and RTSP.
- **Gwell / Yoosee A28b and E27 bulb:** enable *NVR connection* (RTSP/ONVIF) in the Yoosee app; a factory reset
  turns it off. ONVIF listens on port 5000.
- **XiongMai iCSee A28b:** use the camera account from the iCSee app. ONVIF listens on port 8899.
- Create the presets you want (in the camera's app or Frigate). Gwell cameras have none: you save them in this app
  after adding the camera (*Save current view as preset*).
- Give the camera a fixed IP address (DHCP reservation in your router).

The [camera guides](docs/cameras/README.md) cover streams, picture sources and quirks for each model.

### 2. Add the camera

Click **Add camera**, type the camera's address and press **Detect**, or pick the model in the list (see
[Add a camera with detection](#add-a-camera-with-detection)).

| Field | What to enter |
| --- | --- |
| Model | Filled by detection, or picked from the list. The ONVIF port, stream path and hints follow it. |
| Camera address / ONVIF port | The camera's IP address; port 2020 for Tapo, 5000 for Gwell, 8899 for XiongMai. |
| Username / Password | The camera account from step 1. |
| RTSP stream URL | Filled from the camera or the catalog, for example `rtsp://192.0.2.31:554/stream1`. The app adds the camera account to the URL when it saves it. |
| Snapshot URL (optional, recommended) | If Frigate's go2rtc already reads the camera: `http://192.0.2.20:1984/api/frame.jpeg?src=garden`. *Build it from Frigate's go2rtc* fills it from the Frigate host and stream name. Pictures then take a fraction of a second and no extra connection to the camera is opened, and the camera gets live video in the app. Gwell cameras need this or a go2rtc restream. |
| Proxy port | The port Frigate uses for this camera, one per camera, inside the published range (2000-2009 by default). The first free one is filled in. |

Press **Test connection**, then **Add camera**. Detection only probes private network addresses; set
`DETECT_ALLOW_PUBLIC=true` to let it probe a public one.

### 3. Set up the camera

The camera page shows the live picture straight away, with status chips for the connection, calibration and the
Frigate port. A short note appears when something needs attention.

1. **Calibrate.** In the *Calibration* card, pick a preset with a detailed, still scene under *Calibrate at* and
   press *Start calibration* (1 to 4 minutes). Then press *Use recommended* in the same card to set the tolerance.
2. **Save the views.** Open a preset's studio. Point the camera exactly where you want it with the pan/tilt pad or
   the arrow keys and press *Save this view* (`S`). Check the suggested landmarks, add more on fixed objects (`L`)
   and paint dead zones (`D`) over trees, sky or a busy street.
3. **Cover the night.** After dark (lamps on, or infrared), open the preset, put the view on the exact spot and
   save it again. The sample lands in the lighting state the camera is in, shown with a *Now* pill. You can also
   let the app collect suggested samples and approve them in the *Views* tab.
4. **Test.** Use *Go + align* and *Check without moving*. The dashboard shows each camera's live offset and a
   *Correct now* button when it has drifted.

## Frigate setup

Copy the YAML from the Frigate card on the camera page (*Copy YAML*) into your Frigate config. Only the `onvif`
section changes; keep your `ffmpeg` and `detect` settings, which still talk to the camera (or go2rtc) directly:

```yaml
cameras:
  front_gate:
    onvif:
      host: 192.0.2.20        # the machine running PTZ Vision Proxy, not the camera
      port: 2000              # this camera's proxy port
      user: admin             # the camera's own ONVIF account
      password: PASSWORD
```

For a Gwell camera, let go2rtc read the camera and point both Frigate and the app at go2rtc:

```yaml
go2rtc:
  streams:
    garden: rtsp://admin:PASSWORD@192.0.2.32:554/onvif2

cameras:
  garden:
    ffmpeg:
      inputs:
        - path: rtsp://127.0.0.1:8554/garden
          input_args: preset-rtsp-restream
          roles: [detect, record]
    onvif:
      host: 192.0.2.20        # PTZ Vision Proxy
      port: 2001
      user: admin             # Gwell does not check ONVIF credentials, but Frigate needs some
      password: PASSWORD
```

Restart Frigate. Presets called from Frigate's UI or API are now fine-aligned, and the activity feed shows every
alignment. To turn alignment off for one preset, turn off *Fine-align when Frigate selects this preset* in the
studio header; Frigate's requests for it then pass straight through. Each camera guide has a complete Frigate
example.

## Configuration

### Environment variables (`.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `MASTER_ENCRYPTION_KEY` | required | Fernet key that encrypts camera passwords and URLs in the database. Back it up: without it the stored camera credentials cannot be read. |
| `ADMIN_USERNAME` | `admin` | Web interface user name. |
| `ADMIN_PASSWORD` | required, 12 characters or more | Web interface password. |
| `ADMIN_SESSION_SECRET` | required, 24 characters or more | Signs the login cookie. Changing it signs everyone out. |
| `ENABLE_SIMULATION` | `false` (`true` in `.env.example`) | Allows adding simulated cameras. |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING` or `ERROR`. |
| `DATABASE_URL` | `sqlite:////data/ptzvision.db` | SQLite database location inside the container. |
| `REFERENCES_DIR` | `/references` | Where saved views (JPEG) are stored. |
| `LOG_DIR` | `/logs` | Where the JSON-lines log file is written. |
| `DETECT_ALLOW_PUBLIC` | `false` | Lets *Detect* probe a public address. Private addresses are always allowed. |
| `WEB_DIST_DIR` | unset | Folder with a built front-end to serve instead of `app/web` (the image) or `frontend/dist` (a checkout). |

### Ports and volumes

| Item | Purpose |
| --- | --- |
| `8080` | Web interface and API. Change the left side of the mapping in `docker-compose.yml` if it is taken. |
| `2000-2009` | ONVIF proxy ports for Frigate, one per camera. Both sides of the mapping must match, because the app tells Frigate the port it listens on. Widen the range for more than ten cameras. |
| `./data` | SQLite database (cameras, presets, calibration, activity). |
| `./references` | Saved views. |
| `./logs` | `ptz-vision-proxy.jsonl` log file. |

### Per-camera settings reference

Camera page → *Settings*.

| Setting | Default | What it does |
| --- | --- | --- |
| Tolerance (px) | 6 | Alignment stops when the view is this close to the saved spot. Calibration recommends a value from the measured motor precision. |
| Safety limit (% of width) | 15 | The view is never moved further than this from the saved spot. |
| Max corrections | 8 | Correction moves per alignment before giving up. |
| Step gain | 0.75 | Share of the measured error corrected per move. Lower is slower but steadier. |
| Settle: minimum wait (s) | 0.8 | Minimum wait after a move before the picture is trusted. A driver can start new cameras with a longer wait (5 s for the E27 bulb). |
| Settle: give up after (s) | 10 | Maximum wait for the picture to become still and sharp again. |
| Make quick taps move a consistent amount | off | Turns a short tap on Frigate's arrows into one fixed-size move. |
| Tap step (px) / Tap window (ms) | 40 / 250 | Size of that move, and how short a press counts as a tap. |
| Enabled | on | Off stops the Frigate proxy and every correction for this camera. |

## Deploying to a home-lab server

The plain `docker compose up -d --build` from the quick start works on any Docker host with BuildKit, which is the
default builder in current Docker Desktop and Docker Engine with the buildx plugin. The Dockerfile uses a build cache
mount and `--platform=$BUILDPLATFORM`, so the legacy builder (`DOCKER_BUILDKIT=0`, or a server without buildx) cannot
build it. On such a server, build on another machine and copy the image over:
`docker save ptz-vision-proxy:latest | gzip | ssh SERVER 'gunzip | docker load'`.

If you build on a Windows
PC and run on a separate server managed by [Dockge](https://github.com/louislam/dockge), without a registry,
`scripts/push-image-to-server.ps1` automates it. It builds the image, copies it over SSH, restarts the stack, checks
that the new version answers on `/api/health` and serves the web interface, and rolls back by itself if it does
not. The server side is `scripts/remote-deploy.sh`.

Once, on the server (Dockge):

1. Create a stack named `ptz-vision-proxy`. Paste `deploy/compose.yml` into the compose editor and
   `deploy/.env.example` into the .env editor, then fill in the .env. When moving from another machine, copy
   `MASTER_ENCRYPTION_KEY`, `ADMIN_USERNAME`, `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` from that machine's
   `.env`: the camera passwords in the database are encrypted with that key.
2. Save without deploying (the image is not on the server yet).
3. Run `sudo chmod 600 /opt/stacks/ptz-vision-proxy/.env` (adjust to your Dockge stacks folder).

On the PC (PowerShell, in the project folder), you can save your server details in `deploy.local.psd1` (ignored by
git):

```powershell
@{
    RemoteHost           = "192.0.2.50"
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
overwrite a stack that already has a database. Before every update the database is copied to `data/backups/` on
the server (the last 10 are kept).

Afterwards, open `http://SERVER-IP:8080`, copy the Frigate YAML from the camera page again (it now names the
server) and restart Frigate.

## Development

The back-end needs no local Python; it runs in Docker. The front-end needs Node 24 and pnpm 10
(`corepack enable` installs the pinned pnpm).

```bash
# back-end tests and lint
docker build --target dev -t ptz-vision-proxy:dev .
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev pytest -q
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev ruff check app tests scripts
```

For day-to-day work, run the API with `--reload` from the dev image and the Vite dev server next to it. Vite serves
the front-end on <http://localhost:5173> and forwards `/api` to port 8080 (set `PTZ_API=http://host:port` to
change it):

```bash
docker run --rm -it -v "$PWD:/app" -w /app -p 8080:8080 -p 2000-2009:2000-2009 \
  -e ENABLE_SIMULATION=true -e ADMIN_PASSWORD=PASSWORD-PASSWORD \
  -e ADMIN_SESSION_SECRET=a-long-random-session-secret -e MASTER_ENCRYPTION_KEY=YOUR-FERNET-KEY \
  -e DATABASE_URL=sqlite:////app/data/dev.db -e REFERENCES_DIR=/app/data/references -e LOG_DIR=/app/data/logs \
  ptz-vision-proxy:dev uvicorn app.main:app --host 0.0.0.0 --port 8080 --reload
```

Front-end scripts:

| Command | What it does |
| --- | --- |
| `pnpm --dir frontend install` | Installs dependencies. |
| `pnpm --dir frontend dev` | Vite dev server on <http://localhost:5173>. |
| `pnpm --dir frontend lint` | ESLint. |
| `pnpm --dir frontend format` | Prettier. |
| `pnpm --dir frontend typecheck` | Generates the route tree and runs `tsc`. |
| `pnpm --dir frontend test` | Vitest, with API answers mocked by MSW. |
| `pnpm --dir frontend build` | Writes `frontend/dist`; FastAPI serves it on :8080 when present. |
| `pnpm --dir frontend gen:api` | Regenerates `src/api/schema.d.ts` from `frontend/openapi.json`. |

**OpenAPI types.** The front-end types come from the API. After changing a response model in
`app/api/schemas_out.py`, regenerate and commit both files:

```bash
docker run --rm -v "$PWD:/app" -w /app ptz-vision-proxy:dev python scripts/export-openapi.py
pnpm --dir frontend gen:api
```

**CI.** `.github/workflows/ci.yml` runs four jobs on every pull request and on pushes to `main`: the Python tests
and ruff in the dev image, the front-end lint, typecheck, tests and build, a contract check that fails when
`frontend/openapi.json` or `frontend/src/api/schema.d.ts` is stale, and a build of the runtime image. The Docker
image builds the front-end in its own `node:24-alpine` stage, so `docker compose up --build` and the deploy scripts
need no Node on the host.

**Tests.** The Python tests use the simulated camera to check that alignment converges, and that a wrong-direction
calibration is caught and reverted instead of overshooting. They also keep the drivers, the catalog, this README and
the detection fixtures in step.

**Demo GIF and screenshots.** `scripts/render-demo-gif.py` renders `docs/how-it-works.gif` from a real simulated
run. The screenshots in `docs/screenshots/` and `docs/walkthrough.gif` are browser captures of the web app running
with `ENABLE_SIMULATION=true` and three simulated cameras (Front gate, Garden and Porch on ports 2000-2002), at
1440x900 (390x844 for the phone view). The walkthrough is ten of those captures joined with ffmpeg:

```bash
ffmpeg -f concat -safe 0 -i frames.txt \
  -vf "scale=960:600:flags=lanczos,split[a][b];[a]palettegen=max_colors=192[p];[b][p]paletteuse=dither=bayer" \
  -loop 0 docs/walkthrough.gif
```

`frames.txt` lists one `file 'NN.png'` and one `duration 2.2` line per frame. The add-camera detection result
comes from the detection code run against the Gwell A28b test fixture, because the simulator has no ONVIF server.

**Version.** The release number lives in `app/__init__.py` (`__version__`) and `pyproject.toml` (a test keeps them
equal). It is shown in the sidebar footer and returned by `GET /api/health` as `app_version`; `version` there is the
image build id.

| Path | What it does |
| --- | --- |
| `app/proxy/passthrough.py` | Per-camera ONVIF pass-through; intercepts `GotoPreset`, tap nudge |
| `app/control/calibration.py` | Measures direction, scale, backlash, min step, on-screen clock |
| `app/control/aligner.py` | Correction loop with all safety rules |
| `app/control/references.py` | Saved views and landmarks |
| `app/vision/` | Structure image, matching, landmark grading, lighting |
| `app/camera/` | Client protocol, persistent RTSP reader, generic ONVIF client, SOAP helpers, catalog and detection |
| `app/camera/drivers/` | One driver per camera family; see [Camera drivers](#camera-drivers) |
| `app/api/` | JSON API (`routes.py`, `catalog_routes.py`), response models (`schemas_out.py`), sign-in (`auth.py`) |
| `app/web.py` | Serves the built front-end with the right cache headers |
| `frontend/` | Web interface: React, TypeScript, Vite, Tailwind, shadcn/ui, TanStack Router, Query and Form |
| `scripts/export-openapi.py` | Writes `frontend/openapi.json` for the generated front-end types |
| `scripts/render-demo-gif.py` | Renders `docs/how-it-works.gif` from a simulated run |

[CLAUDE.md](CLAUDE.md) holds the project rules for contributors and coding agents: the API contract, data fetching
and UI rules, the camera catalog rules and the public repo rules.

## Adding a camera driver

A camera that handles `RelativeMove`, `GotoPreset` and `Stop` like a Tapo may need no code: pick *Other ONVIF
camera* and try it first. When it does need a driver, the package looks like this:

```
app/camera/drivers/<vendor>_<model>/
  __init__.py   # DRIVER: a CameraDriver with DriverInfo, DriverCapabilities and create_client()
  client.py     # the CameraClient the control layer uses (app/camera/base.py)
  proxy.py      # optional ProxyHooks, when Frigate's ONVIF requests need changing on their way through
```

Register it in `app/camera/drivers/__init__.py`, add a catalog entry in `app/camera/catalog.json` and list the
driver id in this README. `python -m app.camera.detect CAMERA-IP --user USER` prints the camera's fingerprint and a
sanitized fixture for `tests/fixtures/onvif/`. `tests/test_drivers.py` and `tests/test_catalog.py` fail until the
driver, the catalog and the docs agree.

[docs/adding-a-camera-driver.md](docs/adding-a-camera-driver.md) is the full guide: the client protocol, every
`DriverInfo` and `DriverCapabilities` field with values from the existing drivers, the proxy hooks, the catalog
rules, the tests, and how to measure a new camera (bursts, pulses, latency, slack, settle) before you write the
numbers in. `CLAUDE.md` (section *Camera catalog*) lists the rules the tests enforce.

## Security

- The web interface and the proxy ports are meant for your local network only. Do not expose them to the
  internet; use a VPN for remote access.
- The proxy does not add or remove authentication: the camera itself still checks the ONVIF credentials Frigate
  sends.
- Camera passwords and stream URLs are stored encrypted with `MASTER_ENCRYPTION_KEY`. Keep `.env` private
  (`chmod 600`) and never commit it. `.gitignore` already excludes it, along with `data/`, `references/` and
  `logs/`, which contain pictures of your property.
- The web app sends a strict Content-Security-Policy and the session cookie is signed with
  `ADMIN_SESSION_SECRET`.
- The provided compose files run the container as an unprivileged user; `deploy/compose.yml` also uses a
  read-only filesystem with all capabilities dropped.

Found a vulnerability? Follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Known limitations

- Alignment corrects the small misses of a preset recall. If the camera lands far from the saved view (more than
  roughly 5 % of the frame width), matching can fail with "landmarks disagree". The app then sends the camera back
  to the preset instead of guessing.
- Scenes that are mostly sky, plain walls or moving foliage give the matcher little to work with. Put landmarks on
  fixed objects and dead zones over the rest.
- Cameras that move in fixed bursts (Gwell) or timed pulses (XiongMai) cannot move less than one step, so their
  precision is limited to about half a step. See the [camera guides](docs/cameras/README.md).
- Virtual presets on Gwell cameras rely on a dead-reckoned position. Moves made outside this app and Frigate (in
  the Yoosee app, for example) are not seen.
- Wide-angle lenses (XiongMai) shift near and far objects by different amounts after a large tilt. Recalling the
  preset first, then aligning, works better than correcting a large drift in place.
- One instance should drive a camera at a time; do not run two copies against the same cameras.

## Contributing

Contributions are welcome. For a new camera, open an issue with the model, the firmware and the sanitized
fixture that `python -m app.camera.detect CAMERA-IP --user USER` prints (it has no serial, MAC or IP address).
For code, open a pull request with tests; the CI jobs above must pass.

This is a public repository. Screenshots, fixtures and examples use the simulator, documentation addresses
(`192.0.2.x`) and placeholder credentials (`admin` / `PASSWORD`). Never include real camera pictures, addresses or
names.

## License and credits

[MIT](LICENSE): free to use, modify and distribute, including commercially.

---

Envisioned by [GFaller.dev](mailto:contato@gfaller.dev).
