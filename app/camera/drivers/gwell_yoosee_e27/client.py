"""Gwell (Yoosee) E27 lamp-socket bulb camera: the A28b client with this model's motor timing.

The protocol, its quirks and the proxy hooks are the same as on the A28b (see
app.camera.drivers.gwell_yoosee_a28b.client). Measured on one unit (ONVIF model "IPC", hardware "Ver 2.1",
firmware 33.00.25, 640 px sub stream):

  * one ContinuousMove runs the motor for about 1 s. A call during that second is ignored: two calls
    0.3 s apart move as far as one. A round trip takes 0.23-0.25 s.
  * one burst moves about 75-78 px of pan and 64-72 px of tilt, about 12 % of the picture width.
  * pan slack is small (8-10 px). Tilt loses one whole burst each time it changes direction.
  * the camera hangs from the socket and swings for a few seconds after each move.

So an emulated move spaces its calls by one burst plus CALL_MARGIN and counts one burst per call. The edge of
the 1 s window has not been measured, and a call that lands inside a burst would still be counted, so the
margin keeps the dead-reckoned position from drifting if the real burst is a little longer. A held move from
Frigate keeps the short repeat interval: the calls that land inside a burst are ignored and cost nothing.
"""

from app.camera.drivers.gwell_yoosee_a28b.client import BurstTiming, GwellCameraClient

REPEAT_INTERVAL = 0.3  # seconds between calls of a held move
MAX_HOLD = 15.0  # a held move stops after this long without a new ContinuousMove (a lost Stop)
BURST_SECONDS = 1.0  # how long the motor runs after one ContinuousMove (measured: about 1 s)
CALL_MARGIN = 0.2  # extra wait after a burst before an emulated move's next call (the window's edge is unmeasured)
SECONDS_PER_UNIT = 50.0  # one burst = 0.02 units, calibration's first probe; about 3800 px of pan per unit
# Seconds of motor from one end stop to the other (pan, tilt). Not measured. These are the A28b limits in units
# (48 and 32 bursts), not in seconds: the bulb's burst is twice as long, and 48 pan bursts of about 12 % of the
# picture each is more than a full turn for this lens.
TRAVEL_SECONDS = (48.0, 32.0)
MOTION_LATENCY = 2.5  # seconds before a move shows in the pictures; calibration measured 2.26 s through go2rtc
SETTLE_SECONDS = 5.0  # the camera swings for a few seconds after a move; wait this long before trusting a picture


def burst_units() -> float:
    """The smallest move the camera can make, in units: one burst."""
    return BURST_SECONDS / SECONDS_PER_UNIT


class GwellE27CameraClient(GwellCameraClient):
    def timing(self) -> BurstTiming:
        return BurstTiming(BURST_SECONDS, SECONDS_PER_UNIT, REPEAT_INTERVAL, MAX_HOLD, TRAVEL_SECONDS, extends=False,
                           call_margin=CALL_MARGIN)
