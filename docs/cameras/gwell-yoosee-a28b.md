# Gwell / Yoosee A28b

Driver id: `gwell_yoosee_a28b`. Tested on an A28b with Gwell firmware 46.00.x. Single-lens Yoosee cameras on the
same firmware family use this driver too.

The A28b is a cheap dual-lens pan/tilt camera set up with the Yoosee app (OEM Shenzhen Gwelltimes, firmware
strings often say "GWIPC"). Its ONVIF server is small and fragile: no presets, no `RelativeMove`, no working
`Stop`, and many requests make it close the connection without an answer. The driver works around all of that,
and the proxy makes the camera look complete enough for Frigate to offer pan/tilt and presets.

Do not confuse it with the [XiongMai iCSee A28b](xiongmai-icsee-a28b.md), a different camera sold under the same
label. The ONVIF port tells them apart: 5000 here, 8899 there.

## Recognising the camera

| Field | Value |
| --- | --- |
| App | Yoosee |
| ONVIF port | 5000. Authentication is ignored: any password is accepted. |
| ONVIF device service | `/onvif/device_service` (the camera ignores the path) |
| Manufacturer | `Technology` |
| Model | `IPC` |
| HardwareId | `Ver 2.1` |
| Firmware | `46.00.x` |
| RTSP | port 554, `/onvif1` (main) and `/onvif2` (sub). Needs the real password. |
| Lenses | stacked dual lens, or single lens on some units |

The [Gwell E27 bulb](gwell-yoosee-e27.md) reports the same Manufacturer, Model and HardwareId. Detection tells
them apart by the firmware family: 46.00.x is the A28b family, 33.00.x is the bulb. Detection asks the camera
without credentials first, and a Gwell camera answers, so you can detect it before typing the account.

## What works over ONVIF

| Request | Camera answers | What the app does |
| --- | --- | --- |
| `GetDeviceInformation`, `GetProfiles`, `GetStreamUri`, `GetCapabilities`, `GetServices` | Yes | Forwarded. `GetProfiles` gets the default PTZ spaces added; `GetCapabilities` and `GetServices` get their addresses pointed at the proxy. |
| `ContinuousMove` | Yes, as one fixed burst | Driven through the client's repeat loop. |
| `Stop` | Closes the connection | Never sent. The proxy ends the repeat loop and answers itself. |
| `RelativeMove`, `AbsoluteMove` | Closes the connection | Emulated for the app. Refused with a SOAP fault for Frigate. |
| `GetStatus`, `GetNodes`, `GetNode`, `GetConfigurations`, `GetConfiguration`, `GetConfigurationOptions`, `GetServiceCapabilities`, `GetSystemDateAndTime` | No, or closes the connection | Answered by the proxy. |
| `GetPresets`, `GotoPreset` | Closes the connection | Answered by the proxy from the app's virtual presets. |
| `SetPreset`, `RemovePreset`, `GotoHomePosition`, `SetHomePosition` | Closes the connection | Refused with a SOAP fault. |

The camera handles one call at a time. A call takes about 0.21 s while the motor is idle and 0.6-0.7 s while
it runs.

`GetCapabilities` on some units swaps the PTZ and Media addresses or lists a stale IP address. That does no harm
because the camera dispatches on the SOAP body, and the proxy rewrites every address to itself anyway.

## Streams and picture source

| Stream | Path | Picture |
| --- | --- | --- |
| Main | `/onvif1` | Stacked 1920x2160 on dual-lens units. Does not decode on firmware 46.00.53. |
| Sub | `/onvif2` | Stacked 864x976 on dual-lens units, 864x488 on single-lens 46.00.53 units. Recommended. |

The app cannot read these streams itself. It reads RTSP over TCP, and ffmpeg and OpenCV fail on these cameras
over TCP with "Nonmatching transport in server reply". go2rtc, bundled with Frigate, reads them fine. So let
go2rtc read the camera, and give the app one of these:

- go2rtc's frame URL as the snapshot URL (recommended): `http://192.0.2.20:1984/api/frame.jpeg?src=garden`.
- go2rtc's restream as the stream URL: `rtsp://192.0.2.20:8554/garden`.

Use a go2rtc stream that runs all the time, for example because Frigate records it. A stream that go2rtc only
starts on demand can take more than 8 s to give its first frame, and the app gives up before that.

Stacked frames carry the fixed lens on top and the PTZ lens below. The app keeps only the bottom half for vision:
any frame taller than it is wide is treated as a stack (`ptz_lens()` in `app/camera/pictures.py`). Single-lens
frames, or a per-lens stream from an encoder, are used whole.

## How the driver handles it

**Moves.** One `ContinuousMove` runs the motor for one short burst and returns. The velocity makes no
difference: 0.1, 0.3, 0.6 and 1.0 all move the same distance, and a zero-velocity `ContinuousMove` sent right
after does not cut the burst short. Repeating the call every 0.3 s keeps the motor running. The client
serialises every call behind one lock, since the camera handles one at a time.

- A held arrow in Frigate becomes a repeat loop in the client. It ends when Frigate sends `Stop` (answered
  locally) or after 15 s without a new `ContinuousMove`, in case a `Stop` got lost.
- Alignment and calibration need `RelativeMove`. The client emulates it: 1 unit is 25 s of motor, so one burst
  is 0.02 units. Pan runs first, then tilt, and the call returns after the last burst has finished.
- The motor cannot move less than one burst. `move_quantum` is set to one burst, and `app/control/motion.py`
  rounds a smaller correction up to one burst, or drops it when it is below half a burst.

**Parser quirk.** The camera ignores the velocity when `PanTilt` declares its own XML namespace, which is how
Frigate's ONVIF library (zeep) writes it. It still answers 200, so the move looks accepted but the motor never
turns. The client builds every request with the namespaces on the envelope, and the proxy never forwards
Frigate's own `ContinuousMove` body: it runs the move through the client instead.

**Position.** The camera reports none. The client dead-reckons a pose (in the same units) from the seconds the
motor ran, burst by burst, and stores it in the database. The pose drifts with every move, because bursts vary
by about 20 %. Alignment corrects the real view; the pose is only used to aim preset recalls.

**Presets** are virtual: the app stores them as poses with the saved view. Point the camera with Frigate's arrows
or the studio's pan/tilt pad, then save the view as a preset on the camera page. Frigate lists these presets
through the proxy (`GetPresets`). When Frigate calls one, the proxy answers `GotoPreset` at once, the client
moves open loop by the difference between the current pose and the preset's pose, and fine alignment runs from
there. When alignment lands on the preset, the pose is reset to the preset's pose, which clears the drift.
`min_offset_fraction` is 0.25: alignment's search range and safety limit never go below a quarter of the frame
width, because an open-loop recall lands further off than a native one.

**Proxy hooks** (`app/camera/drivers/gwell_yoosee_a28b/proxy.py`):

| Hook | What it does |
| --- | --- |
| `intercept` | Answers the requests listed above locally; routes `ContinuousMove`, `Stop` and `GotoPreset` to the hooks below |
| `rewrite_request` | Adds `Connection: close` to every forwarded call, so an idle kept-alive connection cannot hold up the next move |
| `rewrite_response` | Adds the default PTZ spaces to `GetProfiles`; points `GetCapabilities` and `GetServices` addresses at the proxy |
| `continuous_move` | Runs Frigate's move through the client's repeat loop; a zero velocity stops |
| `stop` | Ends the repeat loop; nothing is sent to the camera |
| `goto_preset` | Answers at once and leaves the move to the app (open loop, then alignment) |
| `upstream_error` | Turns a dropped connection into a SOAP fault, which Frigate handles better than a bare 502 |

The proxy replaces the separate `onvif-shim` container some setups used for this camera. Point Frigate at the
proxy, not at the shim.

## Measured behaviour

Measured on an A28b, firmware 46.00.x, PTZ lens read through a go2rtc restream at 640x360:

| What | Value |
| --- | --- |
| One burst | 26-40 px on a 640 px picture (4-6 % of the width), whatever the velocity |
| Burst spread | about 20 %: 9 bursts out and 9 back ended about 40 px off |
| Round trip | 0.21 s idle, 0.6-0.7 s while the motor runs |
| Calls during a burst | partly merge: 2 calls give about 2 bursts, 4 calls about 3-4 |
| Calibration: pan / tilt scale | about 1324 / 1106 px per unit |
| Calibration: smallest step | 22-26 px (one burst) |
| Calibration: gear slack | 25-65 px; tilt has about one burst of slack |
| Motion latency | about 4.5 s through a go2rtc restream of an ffmpeg re-encoder (the driver default until calibrated) |

Expected precision: about 16 px at 640 px wide. In tests, a pan drift of 17-32 px was corrected to 5-10 px in one
correction. The step size limits it: a correction smaller than half a burst (about 13 px) is not made, because a
whole burst would land further off.

Calibration sets the tolerance it recommends from these numbers. Do not set the tolerance below the smallest
step, or alignment keeps moving back and forth around the target.

## Setup in the app

1. In the Yoosee app enable *NVR connection* (RTSP and ONVIF). A factory reset turns it off.
2. Give the camera a fixed address.
3. Add the camera to go2rtc in Frigate (see below) and check that Frigate shows the picture.
4. In PTZ Vision Proxy press **Add camera**, type the address and press **Detect**. Pick *Gwell (Yoosee) A28b
   and single-lens Yoosee*, or search for *yoosee* or *a28b* in the model list.

![Detection on 192.0.2.32: Gwell A28b strong match, E27 bulb likely match, taken from the simulator](../screenshots/add-camera.png)

| Field | Value |
| --- | --- |
| Model | Gwell (Yoosee) A28b and single-lens Yoosee |
| Camera address / ONVIF port | `192.0.2.32`, `5000` |
| Username / Password | the Yoosee admin account, for example `admin` / `PASSWORD`. ONVIF accepts any password, but give the real one. |
| Snapshot URL | `http://192.0.2.20:1984/api/frame.jpeg?src=garden`. The dialog builds it from *Frigate host* and *go2rtc stream name*. |
| RTSP stream URL | leave empty when the snapshot URL is set, or use `rtsp://192.0.2.20:8554/garden` |
| Proxy port | the first free port in 2000-2009 |

5. Point the camera at each place you want and save a view as a preset. The camera has no presets of its own.
6. Calibrate on one of those presets. Calibration also measures the motion latency of your picture path.

## Setup in Frigate

ffmpeg reads go2rtc's restream; go2rtc reads the camera. Only `onvif` points at the proxy.

```yaml
go2rtc:
  streams:
    garden: rtsp://admin:PASSWORD@192.0.2.32:554/onvif2   # onvif1 does not decode on firmware 46.00.53

cameras:
  garden:
    ffmpeg:
      inputs:
        - path: rtsp://127.0.0.1:8554/garden
          input_args: preset-rtsp-restream
          roles: [detect, record]
    onvif:
      host: 192.0.2.20        # the machine running PTZ Vision Proxy, not the camera
      port: 2001              # this camera's proxy port
      user: admin             # the camera ignores ONVIF credentials, but Frigate needs some
      password: PASSWORD
```

The proxy must reach go2rtc's API on port 1984 of the Frigate host for the frame URL. Publish that port if Frigate
runs in Docker without it.

## Dual-lens notes

Frigate sees the whole stacked frame (fixed lens on top, PTZ lens below) and detects objects in both halves. The
app crops the bottom half on its own, so landmarks, dead zones and saved views all refer to the PTZ lens only.
If you split the lenses with an encoder (for example ffmpeg crops published as two go2rtc streams), give the app
the PTZ-lens stream: it is not taller than it is wide, so it is used whole. Every re-encode adds delay; run
calibration again after changing the picture path.

## Limits

- Presets exist only in this app. Frigate cannot create or delete them (`SetPreset` and `RemovePreset` return a
  SOAP fault). Use the camera page.
- Moves come in whole bursts of 26-40 px. Expect about 16 px precision, not single pixels.
- The pose is dead-reckoned. Moves made in the Yoosee app are not seen at all, and the next preset recall
  starts from a wrong pose. Alignment still corrects the view if it lands within its search range, and a
  successful alignment resets the pose.
- There is no zoom and no home position.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| go2rtc or ffmpeg get `405 Method Not Allowed` on RTSP `OPTIONS` | RTSP (*NVR connection*) is disabled in the Yoosee app, often after a factory reset | Enable *NVR connection* in the Yoosee app. |
| ffmpeg or the app: "Nonmatching transport in server reply" | The camera's RTSP over TCP is broken for ffmpeg and OpenCV | Let go2rtc read the camera and give the app go2rtc's frame URL or restream. |
| `onvif1` gives a black or broken picture | Firmware 46.00.53 sends a main stream that does not decode | Use `onvif2`. |
| No picture for the first seconds, then a timeout | go2rtc starts the stream on demand and the first frame takes more than 8 s | Keep the stream running (Frigate recording it is enough). |
| Frigate's arrows answer but the camera does not move | Frigate talks to the camera directly, and its `PanTilt` namespace makes the camera ignore the velocity | Point Frigate's `onvif` at the proxy. |
| Frigate shows no PTZ controls | Frigate talks to the camera directly, which lacks the PTZ spaces and answers Frigate needs | Point Frigate's `onvif` at the proxy, not at the camera or an old `onvif-shim`. |
| A preset recall lands far off and alignment gives up | The pose drifted, or the camera was moved in the Yoosee app | Move the camera close to the saved view with Frigate's arrows (through the proxy) and recall the preset again. A successful alignment resets the pose. Avoid moving the camera from the Yoosee app. |
| Alignment accepts a picture from before the move | The latency of the picture path is higher than the driver default | Run calibration again after any change to the picture path. |
