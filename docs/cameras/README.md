# Camera guides

One page per camera model the app has been tested with. Each page covers how to recognise the camera, what its
ONVIF server does and does not do, which picture source to use, how the driver handles it, what precision to
expect, the setup in the app and in Frigate, and the problems seen so far.

| Model | Driver id | ONVIF port | Presets | RelativeMove | Lenses | Expected precision | Guide |
| --- | --- | --- | --- | --- | --- | --- | --- |
| TP-Link Tapo TC40, C500 | `tplink_tapo` | 2020 | On the camera | Native | Single | Calibration recommends the tolerance (default 6 px) | [tplink-tapo.md](tplink-tapo.md) |
| Gwell / Yoosee A28b (firmware 46.00.x) | `gwell_yoosee_a28b` | 5000 | In the app (virtual) | Emulated, bursts | Stacked dual lens or single | About 16 px at 640 px wide | [gwell-yoosee-a28b.md](gwell-yoosee-a28b.md) |
| Gwell / Yoosee E27 bulb (firmware 33.00.x) | `gwell_yoosee_e27` | 5000 | In the app (virtual) | Emulated, bursts | Single | Pan within 3.4-4.8 px of a one-burst drift; tilt coarser | [gwell-yoosee-e27.md](gwell-yoosee-e27.md) |
| XiongMai iCSee A28b (XM535) | `xiongmai_icsee_a28b` | 8899 | On the camera | Emulated, timed pulses | Stacked dual lens | About 26-29 px at 640 px wide | [xiongmai-icsee-a28b.md](xiongmai-icsee-a28b.md) |
| Any other ONVIF camera with RelativeMove | `tplink_tapo` (*Other ONVIF camera*) | Camera's own | On the camera | Native | Any | Untested | [tplink-tapo.md](tplink-tapo.md#other-onvif-cameras) |

Precision figures come from calibration and alignment runs on one or two units of each model. They are the
distance between the saved view and where alignment stopped, in pixels of the picture the app reads.

## Picking a picture source

The app needs a still, recent picture after every move. Three sources work:

| Source | Example | When to use it |
| --- | --- | --- |
| The camera's RTSP stream, read by the app | `rtsp://192.0.2.31:554/stream1` | Tapo and XiongMai. Not Gwell: the app reads RTSP over TCP and Gwell cameras fail there. |
| A go2rtc restream | `rtsp://192.0.2.20:8554/garden` | Any camera Frigate's go2rtc already reads. |
| go2rtc's frame URL, as the snapshot URL | `http://192.0.2.20:1984/api/frame.jpeg?src=garden` | The lightest option. No extra connection to the camera. Recommended for Gwell and XiongMai. |

Every hop between the camera and the app adds delay before a move shows in the pictures. Calibration measures
that delay (the motion latency) per camera, so run it again after you change the picture source. Seen so far:
1.1-1.8 s on a Tapo stream, 2-4 s through go2rtc reading the camera directly, 4.5-7 s through a go2rtc restream
of an ffmpeg re-encoder.

## A camera that is not listed

Start with [Adding a camera driver](../adding-a-camera-driver.md). It explains how to measure a new camera and
whether it needs a driver of its own. If the camera handles `RelativeMove`, `GotoPreset` and `Stop` like a Tapo,
pick *Other ONVIF camera* in the add-camera dialog and try it before writing any code.
