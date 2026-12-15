# XiongMai iCSee A28b

Driver id: `xiongmai_icsee_a28b`. Tested on two units.

A dual-lens pan/tilt camera built on a XiongMai XM535 board and set up with the iCSee app. It is sold as "A28b",
the same label as the [Gwell / Yoosee A28b](gwell-yoosee-a28b.md), but it is a different camera with a different
ONVIF server. This one is close to complete: presets live on the camera, `ContinuousMove` and `Stop` work, and
Frigate accepts it directly. One request is dangerous: `RelativeMove` stalls the camera's ONVIF server, so the
driver emulates it and the proxy never forwards it.

## Recognising the camera

| Field | Value |
| --- | --- |
| App | iCSee |
| ONVIF port | 8899, WS-Security authentication |
| ONVIF device service | `/onvif/device_service` |
| Manufacturer | `H264` |
| Model | `XM535_X6E-WEQ_8M` (detection matches `XM535_…`) |
| HardwareId | `00001` |
| Firmware | `V5.07.X02.000A07F3.10010.346532.S.ONVIF 21.06` (detection matches `V5.07.X02.…`) |
| RTSP | port 554, `/cam/realmonitor?channel=0&subtype=0` (main) and `subtype=1` (sub) |
| Lenses | stacked dual lens: fixed lens on top, PTZ lens below |

The port is the quickest check: 8899 is this camera, 5000 is the Gwell one.

## What works over ONVIF

| Request | Works | What the app does |
| --- | --- | --- |
| `GetProfiles`, `GetStreamUri`, `GetCapabilities` | Yes | Forwarded |
| `GetPresets`, `GotoPreset`, `SetPreset`, `RemovePreset` | Yes | Forwarded. Presets live on the camera. |
| `ContinuousMove`, `Stop` | Yes | Forwarded. The motor runs until `Stop`. |
| `RelativeMove` | No: closes the connection without moving, then ONVIF stops answering for a few seconds | Never sent. Emulated for the app; refused with a SOAP fault for Frigate. |
| `AbsoluteMove` | Untested | Never sent; refused for Frigate. The camera has no real position. |
| `GetStatus` | Answers, but always x=-1, y=-1 and `IDLE` | Not used: it is not a position. |
| `GetConfigurationOptions`, `GetNodes`, `GetNode` | Yes | Forwarded with the relative and absolute PTZ spaces removed. |
| Zoom, focus | Advertised | The camera has no zoom lens; Frigate's zoom controls do nothing useful. |

The camera's `DefaultPTZTimeout` is `PT5S` and its `DefaultPTZSpeed` is 0.5.

## Streams and picture source

```
rtsp://USER:PASS@192.0.2.34:554/cam/realmonitor?channel=0&subtype=0   # main, stacked 2304x2592
rtsp://USER:PASS@192.0.2.34:554/cam/realmonitor?channel=0&subtype=1   # sub, stacked
```

RTSP over TCP works with the camera account, so the app can read the main stream directly. A go2rtc frame URL
is still the recommended picture source: it is lighter on the camera and on the app, which otherwise decodes a
2304x2592 stream to look at its bottom half.

The source also decides how long a move takes to show in the pictures:

| Picture path | Delay until a move shows |
| --- | --- |
| go2rtc reading the camera directly | 2-4 s |
| go2rtc restream of an ffmpeg re-encoder (for example one that splits the lenses) | 4.5-7 s |

The driver assumes 2.5 s until calibration measures the real value. Run calibration again after you change the
picture path.

Both streams stack the lenses. The app keeps only the bottom half (the PTZ lens) for vision, since the frame is
taller than it is wide. A per-lens stream from an encoder is used whole.

## How the driver handles it

**Moves.** The client (`app/camera/drivers/xiongmai_icsee_a28b/client.py`) is the generic ONVIF client with an
emulated `RelativeMove`: `ContinuousMove` at speed 0.5 for `|units| x 10` seconds, then `Stop`, pan first and then
tilt. The time between the two commands cannot be made exact, so the shortest pulse is 0.1 s (0.01 units), the
shortest one that moves both axes every time. `move_quantum` is one pulse: a smaller correction is rounded up to
one pulse, or dropped when it is below half a pulse. A pulse never runs longer than 4 s, below the camera's 5 s
timeout, so longer moves are split into several pulses. A `Stop` that fails is sent once more, since a lost
`Stop` leaves the motor running.

**Presets** are native, as on a Tapo. Create them in Frigate or the iCSee app. `GotoPreset` answers at once and
the camera arrives about 5 s later. The camera's own recall lands within about 4 px of where the preset was
saved, so alignment usually has little to correct.

**Proxy hooks** (`app/camera/drivers/xiongmai_icsee_a28b/proxy.py`):

| Hook | What it does |
| --- | --- |
| `intercept` | Refuses `RelativeMove` and `AbsoluteMove` with a SOAP fault (`ter:ActionNotSupported`) |
| `rewrite_response` | Removes the relative and absolute PTZ spaces from `GetConfigurationOptions`, `GetNodes` and `GetNode`. Frigate reads its features from these answers, so it no longer offers `pt-r` (relative autotracking), `zoom-r` or `zoom-a`. |
| `continuous_move`, `stop`, `goto_preset` | End the app's own emulated move first (alignment or a nudge, its `Stop` included), then let Frigate's request through unchanged |

Everything else is forwarded unchanged.

## Measured behaviour

Measured on two units, sub stream 640 px wide, speed 0.5, `Stop` sent after the pulse:

| Pulse | Pan | Tilt |
| --- | --- | --- |
| 0.05 s | about 12 px | unreliable, 0-6 px |
| 0.1 s | about 20 px | about 28 px |
| 0.2 s | about 29 px | about 68 px |

The motor ramps up, so short pulses are not proportional to their length. That is why 0.1 s is the shortest
pulse the driver uses.

| What | Value |
| --- | --- |
| Camera's own `GotoPreset` | lands within about 4 px |
| Calibration precision | about 26-29 px |
| Delay until a move shows | 2-4 s through go2rtc, 4.5-7 s through an ffmpeg re-encoder restream |

Expected precision: the camera's preset recall does most of the work (about 4 px). An in-place correction moves
in pulses of 20-28 px, so alignment of a drift away from a preset lands within about 26-29 px.

## Setup in the app

1. Use the camera account from the iCSee app. It is used for ONVIF and RTSP.
2. Give the camera a fixed address.
3. Create presets in Frigate or the iCSee app.
4. In PTZ Vision Proxy press **Add camera**, type the address and the camera account, and press **Detect**. Pick
   *XiongMai (iCSee) A28b (XM535, dual lens)*, or search for *icsee* or *xm535*.

![Model list with the TP-Link and XiongMai entries and their Tested badges, taken from the simulator](../screenshots/add-camera-models.png)

| Field | Value |
| --- | --- |
| Model | XiongMai (iCSee) A28b (XM535, dual lens) |
| Camera address / ONVIF port | `192.0.2.34`, `8899` |
| Username / Password | the iCSee camera account, for example `admin` / `PASSWORD` |
| Snapshot URL | recommended: `http://192.0.2.20:1984/api/frame.jpeg?src=workshop` |
| RTSP stream URL | or the main stream: `rtsp://192.0.2.34:554/cam/realmonitor?channel=0&subtype=0` |
| Proxy port | the first free port in 2000-2009 |

5. Calibrate on a preset with a detailed, still scene, and save a view for each preset.

## Setup in Frigate

```yaml
go2rtc:
  streams:
    workshop: rtsp://admin:PASSWORD@192.0.2.34:554/cam/realmonitor?channel=0&subtype=0
    workshop_sub: rtsp://admin:PASSWORD@192.0.2.34:554/cam/realmonitor?channel=0&subtype=1

cameras:
  workshop:
    ffmpeg:
      inputs:
        - path: rtsp://127.0.0.1:8554/workshop
          input_args: preset-rtsp-restream
          roles: [record]
        - path: rtsp://127.0.0.1:8554/workshop_sub
          input_args: preset-rtsp-restream
          roles: [detect]
    onvif:
      host: 192.0.2.20        # the machine running PTZ Vision Proxy, not the camera
      port: 2003              # this camera's proxy port
      user: admin             # the camera's ONVIF account
      password: PASSWORD
    # Leave autotracking off for this camera.
```

## Dual-lens notes

Frigate sees the whole stacked frame and detects objects in both lenses. The app crops to the PTZ lens on its
own; landmarks, dead zones and saved views refer to that lens only.

The PTZ lens is wide-angle. After a large tilt, near and far objects shift by different amounts, so the landmarks
disagree and an in-place correction of a large drift fails. Recalling the preset first works: the camera's own
`GotoPreset` lands within about 4 px, and alignment corrects from there.

## Limits

- No real `RelativeMove`: moves are timed pulses of at least 0.1 s (about 20 px pan, 28 px tilt).
- No position: `GetStatus` always reports -1, -1.
- Zoom and focus are advertised but the lens has no zoom.
- Relative autotracking is not offered to Frigate. Keep autotracking off for this camera.
- The wide-angle lens limits how far an in-place correction can reach. Large drifts need a preset recall first.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| The camera stops answering ONVIF for a few seconds, then recovers | Something sent `RelativeMove` straight to the camera (Frigate autotracking, another tool) | Point Frigate's `onvif` at the proxy, which refuses `RelativeMove`. Turn autotracking off. |
| Frigate logs a SOAP fault for `RelativeMove` | The proxy refused it on purpose | Expected. Turn autotracking off. |
| A correction after a preset recall starts before the camera has moved | The camera arrives about 5 s after `GotoPreset` answers, and the latency setting is too low | Raise *Settle: minimum wait* in the camera's settings, and run calibration to measure the latency. |
| Alignment reports that landmarks disagree after a large drift | The wide-angle lens makes near and far objects shift differently | Recall the preset first; alignment corrects from where the camera's recall lands. |
| Alignment stops 20-30 px off | Corrections come in pulses of 20-28 px | Expected. Use *Use recommended* after calibration so the tolerance matches the step. |
| Tilt nudges of the shortest size sometimes do nothing | Tilt pulses below 0.1 s are unreliable (0-6 px at 0.05 s) | The driver already uses 0.1 s. Check that the tolerance is not below one pulse. |
| Pictures arrive 5 s or more after a move | The picture path goes through an ffmpeg re-encoder | Read the camera through go2rtc directly if you can, then calibrate again. |
