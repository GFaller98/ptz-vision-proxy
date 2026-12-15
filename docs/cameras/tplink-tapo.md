# TP-Link Tapo

Driver id: `tplink_tapo` (the default driver; cameras saved as `onvif` by earlier versions use it too).
Tested with the Tapo TC40 and C500. Other pan/tilt Tapo models (C200, C210 and similar) use the same ONVIF
server and should behave the same, but have not been tested.

The Tapo is the camera this project started with. Its ONVIF server is complete: presets live on the camera,
`RelativeMove` works, `GetStatus` reports a real position and `Stop` works. The app drives it with the generic
ONVIF client and changes only one thing (see [How the driver handles it](#how-the-driver-handles-it)).

## Recognising the camera

| Field | Value |
| --- | --- |
| App | Tapo (TP-Link) |
| ONVIF port | 2020, WS-Security authentication |
| ONVIF device service | `/onvif/device_service` |
| Manufacturer | starts with `tp-link` (case-insensitive) |
| Model | `C…` or `TC…`, sometimes with a `Tapo ` prefix (for example `C500`) |
| RTSP | port 554, `/stream1` (main) and `/stream2` (sub) |
| Lenses | single |

The Manufacturer and Model patterns come from public documentation and have not been checked on a real
`GetDeviceInformation` answer yet, so detection never ranks a Tapo above "medium" confidence. The fixture in
`tests/fixtures/onvif/tplink_tapo.device_info.xml` is built from documentation too. If you own a Tapo, run
`python -m app.camera.detect 192.0.2.31 --user admin` and send the fingerprint it prints: that is enough to
mark the fields as verified.

## What works over ONVIF

| Request | Works | Notes |
| --- | --- | --- |
| `GetProfiles`, `GetStreamUri`, `GetCapabilities` | Yes | |
| `GetPresets`, `GotoPreset`, `SetPreset`, `RemovePreset` | Yes | Presets live on the camera. Create them in the Tapo app or in Frigate. |
| `RelativeMove` | Yes | Refused with `InvalidArgVal` when the largest component is 0.01 units or less. |
| `ContinuousMove`, `Stop` | Yes | |
| `GetStatus` | Yes | Reports a real position. |
| Zoom | No | The tested models have no optical zoom. |

## Streams and picture source

| Stream | URL |
| --- | --- |
| Main | `rtsp://USER:PASS@192.0.2.31:554/stream1` |
| Sub | `rtsp://USER:PASS@192.0.2.31:554/stream2` |

The app reads `stream1` directly without trouble. If Frigate's go2rtc already restreams the camera, prefer
go2rtc's frame URL as the snapshot URL (`http://192.0.2.20:1984/api/frame.jpeg?src=front_gate`): a picture then
takes a fraction of a second and the app opens no extra connection to the camera. That matters when Frigate
and the Tapo app already hold RTSP sessions open.

## How the driver handles it

- **Moves.** Alignment and calibration use the camera's own `RelativeMove`. The Tapo refuses moves of 0.01 units
  or less (about 45 px of pan or 13 px of tilt at 1920 px wide) with an `InvalidArgVal` fault. The driver turns that
  fault into `MoveTooSmall`, and `app/control/motion.py` makes a small move as two accepted ones along the
  dominant axis: back off by `m`, then go forward by `m` plus the wanted amount. The final approach always comes
  from the same side, so the gear-slack compensation stays valid. The app learns the limit from the refusals.
- **Presets** are native. When Frigate calls a preset, the proxy lets `GotoPreset` through, waits for the camera
  to arrive and settle, then compares the picture with the saved view and corrects it.
- **Proxy hooks.** None. Every other request from Frigate passes through unchanged.
- **Motion latency.** The driver assumes 2.5 s until calibration has measured it.

## Measured behaviour

Measured on a TC40 and a C500 at 1920 px wide:

| What | Value |
| --- | --- |
| Pan scale | about 4,500 px per unit |
| Tilt scale | about 1,300 px per unit |
| Smallest accepted move | larger than 0.01 units |
| Gear slack | small on pan, about 0.065 units on tilt (more than one test move) |
| Delay before a move shows in `stream1` | 1.1-1.8 s |
| Blur after a move | 1-3 s |

The test cameras were mounted in their factory (upside-down) orientation, where pan behaves normally and tilt is
reversed. Calibration measures the direction of each axis, so any mounting works.

Precision depends mostly on the scene. Calibration measures the motor's repeatability and recommends a tolerance;
press *Use recommended* after it finishes. The default tolerance is 6 px.

## Setup in the app

1. In the Tapo app open *Camera settings, Advanced settings, Camera Account* and create a user name and password.
   This account is used for both ONVIF and RTSP.
2. Create the presets you want in the Tapo app or in Frigate.
3. Give the camera a fixed address (a DHCP reservation in your router).
4. In PTZ Vision Proxy press **Add camera**, type the address and the camera account, and press **Detect**.
   Pick *TP-Link Tapo* in the results, or search for *tapo* in the model list.

![Model list with the TP-Link and XiongMai entries and their Tested badges, taken from the simulator](../screenshots/add-camera-models.png)

| Field | Value |
| --- | --- |
| Model | TP-Link Tapo (TC40, C500 and similar) |
| Camera address / ONVIF port | `192.0.2.31`, `2020` |
| Username / Password | the Camera Account, for example `admin` / `PASSWORD` |
| RTSP stream URL | `rtsp://192.0.2.31:554/stream1` (the app adds the account when it saves) |
| Snapshot URL | optional: `http://192.0.2.20:1984/api/frame.jpeg?src=front_gate` |
| Proxy port | the first free port in 2000-2009 |

Then calibrate on a preset with a detailed, still scene, and save a view for each preset.

Detection makes at most two authenticated attempts per port, because a Tapo locks the account after repeated
failed logins. If detection says *credentials rejected*, check the account in the Tapo app before trying again.

## Setup in Frigate

Only the `onvif` section points at the proxy. ffmpeg and go2rtc keep reading the camera directly.

```yaml
go2rtc:
  streams:
    front_gate: rtsp://admin:PASSWORD@192.0.2.31:554/stream1

cameras:
  front_gate:
    ffmpeg:
      inputs:
        - path: rtsp://127.0.0.1:8554/front_gate
          roles: [detect, record]
    onvif:
      host: 192.0.2.20        # the machine running PTZ Vision Proxy, not the camera
      port: 2000              # this camera's proxy port
      user: admin             # the Tapo Camera Account
      password: PASSWORD
```

The camera page has the same YAML with your values under *Copy YAML*.

## Night and infrared

A Tapo switches to infrared at night and the picture turns grey. Alignment keeps a separate set of saved views
for day, night with lamps and night infrared. Save a view in each state from the preset studio; the sample lands
in the state the camera is in.

![Preset studio showing the lighting states, taken from the simulator](../screenshots/studio-lighting-infrared.png)

## Limits

- `RelativeMove` of 0.01 units or less is refused; the app works around it with two-step moves, which take a
  little longer (0.8 s between the two moves).
- Tilt slack is large. Calibration measures it, and alignment adds it when tilt reverses.
- Alignment runs when a preset is called. Moves made from the Tapo app or Frigate's arrows are not corrected
  until the next preset recall (or *Correct now* on the dashboard).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| *Test connection* says the credentials were rejected | The account is the TP-Link cloud account, not the Camera Account, or the account is locked after failed attempts | Use the Camera Account from the Tapo app. Wait a few minutes if it was locked. |
| No picture: "cannot open the RTSP stream" | The camera allows no more RTSP viewers | Use go2rtc's frame URL as the snapshot URL. |
| Small corrections take two moves | Moves of 0.01 units or less are refused | Expected. The app splits them on purpose. |
| Alignment accepts a picture from before the move | The motion latency is too low for the picture path | Run calibration again; it measures the latency. |
| Tilt corrections overshoot after a reversal | Tilt slack not measured yet | Calibrate. Pick a scene with detail above and below the centre. |

## Other ONVIF cameras

Any ONVIF camera that handles `RelativeMove`, `GotoPreset` and `Stop` like a Tapo can use this driver: pick
*Other ONVIF camera* in the add-camera dialog. The app measures direction, scale, slack and smallest step during
calibration, so nothing Tapo-specific is assumed apart from the `InvalidArgVal` mapping. Reports for cameras
that work this way are welcome. If the camera drops `RelativeMove` or has no presets, it needs a driver: see
[Adding a camera driver](../adding-a-camera-driver.md).
