"""Gwell (Yoosee) E27 lamp-socket PTZ bulb camera. Same ONVIF stack and proxy hooks as the A28b; only the motor
timing differs. The camera hangs from the socket, so new cameras wait 5 s after a move, and its tilt has one
burst of gear slack that calibration cannot always see.
"""

from app.camera.drivers.base import DriverCapabilities, DriverInfo
from app.camera.drivers.gwell_yoosee_a28b import GwellDriver
from app.camera.drivers.gwell_yoosee_e27.client import (
    MOTION_LATENCY,
    SETTLE_SECONDS,
    GwellE27CameraClient,
    burst_units,
)


class GwellE27Driver(GwellDriver):
    info = DriverInfo(id="gwell_yoosee_e27", vendor="Gwell (Yoosee)", model="E27 bulb",
                      label="Gwell Yoosee E27 bulb (ONVIF, no presets on the camera)", default_onvif_port=5000)
    capabilities = DriverCapabilities(
        relative_move_native=False,
        presets="virtual",
        status_reliable=False,
        stop_supported=False,
        motion_latency=MOTION_LATENCY,
        nudge_fallback=burst_units(),  # one burst is already about 12 % of the picture
        move_quantum=burst_units(),
        min_offset_fraction=0.25,  # an open-loop preset recall lands further off than a native one
        min_backlash=(0.0, burst_units()),  # tilt loses one burst on every reversal
        settle_min_seconds=SETTLE_SECONDS,
    )
    client_class = GwellE27CameraClient


DRIVER = GwellE27Driver()
