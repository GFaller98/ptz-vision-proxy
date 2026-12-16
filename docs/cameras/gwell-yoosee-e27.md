# Gwell / Yoosee E27 bulb

Driver id: `gwell_yoosee_e27`. Tested on one unit with firmware 33.00.25.

A pan/tilt camera built into a light bulb that screws into an E27 lamp socket. It is sold under names like
"Yoosee E27 Wifi Bulb Camera PTZ" (OEM Shenzhen Gwelltimes, no public model number) and set up with the Yoosee
app. It runs the same Gwell ONVIF stack as the [A28b](gwell-yoosee-a28b.md), so the driver reuses the A28b
driver: the same workarounds, the same proxy hooks and virtual presets. Only the motor timing differs, plus two
mechanical quirks: tilt slack and swinging.

## Recognising the camera

| Field | Value |
| --- | --- |
| App | Yoosee |
| ONVIF port | 5000. Authentication is ignored: any password is accepted. |
| ONVIF device service | `/onvif/device_service` (the camera ignores the path) |
| Manufacturer | `Technology` |
| Model | `IPC` |
| HardwareId | `Ver 2.1` |
| Firmware | `33.00.x` (tested: `33.00.25`) |
| RTSP | port 554, `/onvif1` and `/onvif2`. Needs the real password. |
| Lenses | single |

The Manufacturer, Model and HardwareId are the same as on the A28b. Detection tells them apart by the firmware
family (33.00.x here, 46.00.x on the A28b), and the stream sizes in `GetProfiles` show a single-lens picture. If
detection offers both, pick the bulb when the camera hangs from a lamp socket.

## What works over ONVIF

Exactly as on the A28b. In short:

| Request | Camera answers | What the app does |
| --- | --- | --- |
| `GetDeviceInformation`, `GetProfiles`, `GetStreamUri`, `GetCapabilities`, `GetServices` | Yes | Forwarded, with PTZ spaces added and addresses pointed at the proxy |
| `ContinuousMove` | Yes, as one burst of about 1 s | Driven through the client |
| `Stop`, `RelativeMove`, `AbsoluteMove`, `GetStatus`, `GetNodes`, `GetPresets`, `GotoHomePosition` | Closes the connection | Never sent. Answered, emulated or refused by the proxy. |
| `SetPreset`, `RemovePreset` | Closes the connection | Refused with a SOAP fault. Presets live in the app. |

See the [A28b guide](gwell-yoosee-a28b.md#what-works-over-onvif) for the full table and the parser quirk with
Frigate's `PanTilt` namespace, which applies here too.

## Streams and picture source

| Stream | Path | Picture |
| --- | --- | --- |
| Main | `/onvif1` | H.264 1280x720 |
| Sub | `/onvif2` | H.264 640x360. Recommended. |

Both carry PCMA audio at 16 kHz. As with the A28b, the app cannot read the camera's RTSP over TCP ("Nonmatching
transport in server reply"). Let go2rtc read `onvif2`, and give the app go2rtc's frame URL as the snapshot URL
(`http://192.0.2.20:1984/api/frame.jpeg?src=porch`) or its restream as the stream URL
(`rtsp://192.0.2.20:8554/porch`).

The pixel figures below are for the 640 px wide sub stream. On the 1280 px main stream they roughly double.

## How the driver handles it

The client is the A28b client with another `BurstTiming` (`app/camera/drivers/gwell_yoosee_e27/client.py`):

| Setting | A28b | E27 bulb | Why |
| --- | --- | --- | --- |
| Burst length | 0.5 s (inferred) | 1.0 s (measured) | The bulb's motor runs about 1 s per call |
| Seconds of motor per unit | 25 | 50 | Keeps one burst at 0.02 units, calibration's first probe |
| Calls during a burst | partly extend it | ignored (`extends=False`) | Two calls 0.3 s apart move as far as one |
| Gap after a burst before the next emulated call | 0 | 0.2 s | The exact end of the 1 s window is not measured |
| Tap nudge before calibration | 2 bursts | 1 burst | One burst is already about 12 % of the picture |
| Minimum tilt slack | none | 1 burst (`min_backlash`) | Tilt loses one burst on every reversal |
| Settle: minimum wait for a new camera | 0.8 s (app default) | 5 s (`settle_min_seconds`) | The bulb swings after a move |
| Motion latency until calibrated | 4.5 s | 2.5 s | Measured through each test setup |

- **Emulated moves** send one call per burst, each 0.2 s after the previous burst has ended, so about 1.45 s
  apart with the 0.23-0.25 s round trip. Each call counts as one burst in the pose.
- **Held moves from Frigate** keep the 0.3 s repeat. The calls that land inside a burst are ignored by the camera
  and cost nothing; only whole bursts are counted.
- **Presets** are virtual, as on the A28b: saved in the app as a pose plus the saved view, recalled open loop,
  then fine-aligned. A successful alignment resets the pose.
- **Tilt slack.** Calibration does not always see the tilt slack (one run reported none, because the bulb was
  still swinging after the reversal). The driver tells calibration that tilt has at least one burst of slack,
  and alignment adds it when tilt changes direction.

## Measured behaviour

Measured on one unit, firmware 33.00.25, `onvif2` at 640x360:

| What | Value |
| --- | --- |
| One burst | about 1 s of motor; 75-78 px of pan and 64-72 px of tilt (about 12 % of the width) |
| Calls within 1 s | merge into one burst |
| Round trip | 0.23-0.25 s |
| Calibration: pan / tilt scale | 3748-3885 / 3185-3610 px per unit |
| Pan slack | small, 8-10 px |
| Tilt slack | one whole burst on each direction change. Three moves up moved 0, +53 and +64 px; three moves down then moved -4, -97 and -66 px. |
| Swing | the bulb hangs from the socket and swings for about 5 s after a move |
| Motion latency | 2.3-4 s through go2rtc (calibration measured 2.26 s on one run) |

Expected precision: a pan drift of one burst (75-78 px) was corrected to within 3.4-4.8 px in one correction,
4 times out of 4. Tilt is coarser. A tilt error below half a burst (about 30 px) is left alone, since a whole
burst would land further off, and a tilt correction that reverses direction is less reliable than a pan one
because of the slack.

## Setup in the app

1. In the Yoosee app enable *NVR connection* (RTSP and ONVIF). A factory reset turns it off.
2. Give the bulb a fixed address.
3. Add `onvif2` to go2rtc in Frigate (see below) and check the picture in Frigate.
4. In PTZ Vision Proxy press **Add camera**, type the address and press **Detect**. Pick *Gwell (Yoosee) E27
   bulb*, or search for *bulb* or *e27*.

![Detection on a Gwell camera: the A28b is the strong match and the E27 bulb a likely one, taken from the simulator](../screenshots/add-camera.png)

| Field | Value |
| --- | --- |
| Model | Gwell (Yoosee) E27 bulb |
| Camera address / ONVIF port | `192.0.2.33`, `5000` |
| Username / Password | the Yoosee admin account, for example `admin` / `PASSWORD` |
| Snapshot URL | `http://192.0.2.20:1984/api/frame.jpeg?src=porch` |
| RTSP stream URL | leave empty, or `rtsp://192.0.2.20:8554/porch` |
| Settle: minimum wait (s) | leave empty to get the bulb's 5 s default |
| Proxy port | the first free port in 2000-2009 |

5. Save a view as a preset for each place you want. The camera has no presets of its own.
6. Calibrate on one of them. Wait until the bulb hangs still before you start.

The 5 s settle default only applies when the camera is added with this driver. A bulb added earlier, or added
as an A28b, keeps its own value: set *Settle: minimum wait* to 5 s in its settings. If your bulb sits firmly in
its socket and does not swing, you can lower it.

## Setup in Frigate

```yaml
go2rtc:
  streams:
    porch: rtsp://admin:PASSWORD@192.0.2.33:554/onvif2

cameras:
  porch:
    ffmpeg:
      inputs:
        - path: rtsp://127.0.0.1:8554/porch
          input_args: preset-rtsp-restream
          roles: [detect, record]
    onvif:
      host: 192.0.2.20        # the machine running PTZ Vision Proxy, not the camera
      port: 2002              # this camera's proxy port
      user: admin             # the camera ignores ONVIF credentials, but Frigate needs some
      password: PASSWORD
```

## Limits

- Moves come in whole bursts of about 12 % of the picture. Nothing smaller is possible, so the picture can only
  be placed to within half a burst on its own; alignment then corrects what it can.
- Tilt loses one burst on every reversal. Tilt corrections are coarser than pan corrections.
- The bulb swings after every move. Each alignment step waits at least 5 s, so an alignment takes longer than on
  other cameras.
- Presets exist only in this app, the pose is dead-reckoned, and moves made in the Yoosee app are not seen. See
  the [A28b limits](gwell-yoosee-a28b.md#limits).
- The travel range has not been measured. The driver uses the A28b's limits in units as an upper bound.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| go2rtc or ffmpeg get `405 Method Not Allowed` on RTSP `OPTIONS` | RTSP (*NVR connection*) is disabled in the Yoosee app | Enable *NVR connection*. Check again after a factory reset. |
| "Nonmatching transport in server reply" | ffmpeg and OpenCV over TCP fail on this camera | Let go2rtc read the camera; give the app go2rtc's frame URL or restream. |
| Alignment measures a different offset at each step, or reports that landmarks disagree | The bulb is still swinging when the picture is taken | Set *Settle: minimum wait* to 5 s or more in the camera's settings. |
| Two quick taps on Frigate's arrows move only once | Calls within 1 s merge into one burst | Expected. Hold the arrow, or wait a second between taps. |
| A tilt correction does nothing, then the next one overshoots | Tilt slack swallowed the first burst after a reversal | Calibrate again on a still scene. The driver already assumes one burst of tilt slack. |
| Calibration reports no tilt slack | The bulb swung during the reversal test | Expected. The driver's one-burst floor still applies. |
| Detection offers the A28b instead | The firmware family was not read, or a new firmware branch | Pick the E27 bulb by hand and report the firmware string it shows. |
