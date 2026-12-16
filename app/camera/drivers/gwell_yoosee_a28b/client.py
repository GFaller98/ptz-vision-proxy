"""Gwell (Yoosee) ONVIF client: raw SOAP over httpx, with RelativeMove emulated by timed ContinuousMove.

What the camera does (A28b on firmware 46.00.x, and the single-lens Gwell units on 33.00.x):

  * ContinuousMove runs the motor for one short burst (under a second) and returns. Repeating it every
    300 ms keeps the motor running. There is no working Stop: the motor halts on its own after the last
    burst. Stop, RelativeMove, AbsoluteMove, GetStatus, GetNodes, GetPresets and GotoHomePosition close
    the TCP connection without an answer, so this client never sends them.
  * The camera handles one call at a time, so one lock serialises every call this client makes. A call
    takes about 0.2 s when the motor is idle and 0.6-0.7 s while it runs. Calls sent during a burst partly
    merge: 2 calls give about 2 bursts, 4 calls about 3-4.
  * One ContinuousMove is a fixed burst whatever the velocity: 0.1, 0.3, 0.6 and 1.0 all move the same
    distance, and a zero-velocity ContinuousMove sent right after does not cut the burst short.
  * The camera dispatches on the SOAP body and ignores the URL path (its GetCapabilities even swaps the
    PTZ and Media addresses), so the paths here are fixed.

Units. A move of 1.0 unit is SECONDS_PER_UNIT seconds of ContinuousMove. relative_move holds
the motor for |units| * SECONDS_PER_UNIT seconds, pan first and then tilt, and waits until the last burst
has finished. The motor cannot move for less than one burst (BURST_SECONDS), so the smallest move is
BURST_SECONDS / SECONDS_PER_UNIT units: min_command and move_quantum are set to it, and
app.control.motion rounds smaller moves to one burst or to nothing.

The client also dead-reckons the camera's position (pose) in these units from what it sent, because the
camera reports none. Virtual presets are poses; goto_preset moves open loop by the difference. The pose
and the emulated moves count the same thing: the seconds the motor ran, burst by burst. When a call takes
longer than a burst, the motor stops between bursts and those gaps are not counted.

Measured on an A28b (firmware 46.00.x, PTZ lens read through a go2rtc restream at 640x360): one burst
moves the picture 26-40 px (4-6 % of the width) and bursts vary by about 20 %, so 9 bursts out and 9 back
ended about 40 px off. Calibration found 1324 px/unit pan and 1106 px/unit tilt, a smallest step of 26 px
pan and 22 px tilt (one burst, as burst_units() predicts), 50-65 px of gear slack and 1.4-4.8 px
repeatability. The burst's length in seconds has not been timed. The ratio of BURST_SECONDS to
SECONDS_PER_UNIT sets the step size, which matches the measured smallest step. BURST_SECONDS on its own
only decides how calls that overlap a burst are counted and how long an emulated move waits at the end.

Models on the same firmware family differ only in how their motor answers ContinuousMove: the burst
length, the speed, and whether a call during a burst extends it. That is BurstTiming, from timing().
The E27 bulb driver subclasses this client and overrides timing() alone.
"""

import asyncio
import logging
import math
import re
import time
from collections.abc import Callable
from dataclasses import dataclass

import httpx
import numpy as np

from app.camera.base import CameraCommandError, CameraPresetInfo, Capabilities, MoveTooSmall
from app.camera.drivers.gwell_yoosee_a28b.soap import continuous_move_body, envelope, wsse_header
from app.camera.onvif.soap import SOAP_MEDIA_TYPE
from app.camera.pictures import StreamPictures, ptz_lens

logger = logging.getLogger(__name__)

REPEAT_INTERVAL = 0.3  # seconds from one ContinuousMove to the next, and never before the previous answer
MAX_HOLD = 15.0  # a held move stops after this long without a new ContinuousMove (a lost Stop)
# How long the motor runs after one ContinuousMove. Not timed directly; with SECONDS_PER_UNIT it makes one
# burst 0.02 units, which calibration confirmed (26 px pan at 1324 px/unit).
BURST_SECONDS = 0.5
SECONDS_PER_UNIT = 25.0  # one unit of relative move = this many seconds of motor (one burst = 0.02 units)
# Seconds before a move shows in the pictures. Through an encoder's go2rtc restream calibration measured
# about 4.5 s (it was a 1.5 s guess before). Calibration measures it per camera; this is the value until then.
MOTION_LATENCY = 4.5
CALL_TIMEOUT = 5.0
MAX_FAILURES = 3  # a held move gives up after this many failed calls in a row
# Seconds of motor from one end stop to the other (pan, tilt). Upper bounds, not measured: 12 s of
# pan and 8 s of tilt reached the end stops from an unknown start, so these allow twice that. The pose never
# spans more than this, so holding a move against an end stop cannot push it further away.
TRAVEL_SECONDS = (24.0, 16.0)
DEFAULT_PROFILE = "IPCProfilesToken0"


def burst_units() -> float:
    """The smallest move the camera can make, in units: one burst."""
    return BURST_SECONDS / SECONDS_PER_UNIT


@dataclass(frozen=True)
class BurstTiming:
    """How one model's motor answers ContinuousMove. Models with the same protocol differ only here."""

    burst_seconds: float  # how long the motor runs after one ContinuousMove
    seconds_per_unit: float  # one unit of relative move = this many seconds of motor
    repeat_interval: float  # seconds from one ContinuousMove to the next in a held move
    max_hold: float  # a held move stops after this long without a new ContinuousMove
    travel_seconds: tuple[float, float]  # seconds of motor from one end stop to the other (pan, tilt), upper bounds
    # True: a call during a burst makes the motor run until one burst after that call. False: the camera
    # ignores it (the calls merge into one burst), so an emulated move waits for each burst to end.
    extends: bool = True
    # Where calls merge: the extra wait after a burst ends before an emulated move sends its next call, in
    # case the real burst runs a little longer than burst_seconds. A swallowed call would still count.
    call_margin: float = 0.0

    @property
    def burst_units(self) -> float:
        return self.burst_seconds / self.seconds_per_unit


@dataclass
class _Hold:
    x: float
    y: float
    deadline: float


class GwellCameraClient(StreamPictures):
    def __init__(
        self,
        host: str,
        port: int,
        username: str,
        password: str,
        stream_url: str,
        snapshot_url: str = "",
        profile_token: str | None = None,
        persistent_stream: bool = True,
        motion_latency: float = MOTION_LATENCY,
        pose: tuple[float, float] = (0.0, 0.0),
        on_pose: Callable[[float, float], None] | None = None,
        preset_pose: Callable[[str], tuple[float, float] | None] | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self.username = username
        self.password = password
        self.stream_url = stream_url
        self.snapshot_url = snapshot_url
        self.profile_token = profile_token
        self.persistent_stream = persistent_stream
        self.motion_latency = motion_latency
        self.min_command = self.timing().burst_units  # the smallest move relative_move accepts
        self.move_quantum = self.timing().burst_units
        self.settled_sharpness: float | None = None
        self.pose = [float(pose[0]), float(pose[1])]  # dead-reckoned pan/tilt in this client's units
        self._seen = [[p, p] for p in self.pose]  # lowest and highest pose since the last correction, per axis
        self.last_move: tuple[float, float] = (0.0, 0.0)  # what the last relative_move really did, estimated
        self._on_pose = on_pose
        self._preset_pose = preset_pose
        self._transport = transport
        self._profile: str | None = None
        self._locks: dict[str, tuple[asyncio.AbstractEventLoop, asyncio.Lock]] = {}
        self._mover: asyncio.Task | None = None  # the hold or emulated move that is running
        self._hold: _Hold | None = None
        self._motor_until = 0.0  # monotonic time when the last burst ends
        self._last_sent = 0.0  # monotonic time the last request went out

    def timing(self) -> BurstTiming:
        """This model's motor timing. Read from the module constants on every call, so tests can patch them."""
        return BurstTiming(BURST_SECONDS, SECONDS_PER_UNIT, REPEAT_INTERVAL, MAX_HOLD, TRAVEL_SECONDS)

    # -- SOAP -------------------------------------------------------------------------------
    def _loop_lock(self, name: str) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        held = self._locks.get(name)
        if held is None or held[0] is not loop:  # a client outlives a test's event loop
            held = self._locks[name] = (loop, asyncio.Lock())
        return held[1]

    def _lock(self) -> asyncio.Lock:
        """Held for each call to the camera, which handles one at a time."""
        return self._loop_lock("camera")

    def _mover_lock(self) -> asyncio.Lock:
        """Held while the running hold or move is replaced, so a Stop cannot slip in between."""
        return self._loop_lock("mover")

    async def _call(self, service: str, body: str, operation: str, sending: asyncio.Event | None = None) -> str:
        """POST one request. Raises CameraCommandError for a fault and httpx errors for a dead connection.

        sending is set once the request has its turn and goes out.
        """
        header = wsse_header(self.username, self.password) if self.password else ""
        url = f"http://{self.host}:{self.port}/onvif/{service}"
        async with self._lock():
            self._last_sent = time.monotonic()
            if sending is not None:
                sending.set()
            async with httpx.AsyncClient(transport=self._transport, timeout=CALL_TIMEOUT) as http:
                response = await http.post(url, content=envelope(body, header),
                                           headers={"Content-Type": SOAP_MEDIA_TYPE, "Connection": "close"})
        text = response.text
        if response.status_code >= 400 or re.search(r"<(?:[\w.-]+:)?Fault\b", text):
            reason = re.search(r"<(?:[\w.-]+:)?Text\b[^>]*>([^<]*)<", text)
            raise CameraCommandError(
                f"The camera refused {operation} ({reason.group(1).strip() if reason else f'HTTP {response.status_code}'})"
            )
        return text

    async def _token(self) -> str:
        if self._profile is None:
            self._profile = self.profile_token or (await self.discover())[0]
        return self._profile

    # -- PTZ --------------------------------------------------------------------------------
    async def discover(self) -> tuple[str, Capabilities, list[CameraPresetInfo]]:
        """The profile to move, from GetProfiles. Presets are the app's own (virtual), so none come from here.

        Never asks for presets, status or nodes: the camera drops the connection on those.
        """
        xml = await self._call("media_service", "<trt:GetProfiles/>", "GetProfiles")
        tokens = re.findall(r'<(?:[\w.-]+:)?Profiles\b[^>]*?\stoken="([^"]*)"', xml)
        if not tokens:
            raise RuntimeError("camera exposes no ONVIF media profiles")
        self._profile = self.profile_token if self.profile_token in tokens else tokens[0]
        capabilities = Capabilities(relative_move=True, continuous_move=True, absolute_move=False, status=False)
        return self._profile, capabilities, []

    @property
    def moving(self) -> bool:
        """True while a hold or a move runs, or the last burst has not finished."""
        return bool(self._mover and not self._mover.done()) or time.monotonic() < self._motor_until

    async def _send(self, x: float, y: float) -> tuple[float, float, float]:
        """One ContinuousMove. Returns (sent, answered) monotonic times and the motor seconds it added.

        A request that already went out runs to its end even when the caller is cancelled (a Stop): the
        camera runs that burst, so the pose must count it.
        """
        token = await self._token()
        sending = asyncio.Event()
        call = asyncio.ensure_future(self._burst(token, x, y, sending))
        try:
            return await asyncio.shield(call)
        except asyncio.CancelledError:
            if sending.is_set():
                call.add_done_callback(self._late_burst)
            else:
                call.cancel()  # still waiting for its turn: nothing reached the camera
            raise

    async def _burst(self, token: str, x: float, y: float, sending: asyncio.Event) -> tuple[float, float, float]:
        await self._call("ptz_service", continuous_move_body(token, x, y), "ContinuousMove", sending)
        sent, answered = self._last_sent, time.monotonic()
        timing = self.timing()
        covered = self._covered(answered, timing)
        if covered or timing.extends:
            self._motor_until = answered + timing.burst_seconds
        units = covered / timing.seconds_per_unit
        for axis, velocity in enumerate((x, y)):
            if velocity:
                self._add_pose(axis, math.copysign(units, velocity))
        return sent, answered, covered

    def _covered(self, answered: float, timing: BurstTiming) -> float:
        """Motor seconds a call answered at this time adds. The motor runs from about the answer until one
        burst later. On a model whose calls extend the burst, a call during a burst only adds the part after
        the previous one ends; on the others it adds nothing.
        """
        if not timing.extends and answered < self._motor_until:
            return 0.0
        return max(answered + timing.burst_seconds - max(answered, self._motor_until), 0.0)

    def _late_burst(self, call: asyncio.Future) -> None:
        if not call.cancelled() and call.exception() is None:
            self._pose_changed()

    def _add_pose(self, axis: int, units: float) -> None:
        # The camera cannot be further than its whole travel from any pose it has been at. Past that, it
        # sat against an end stop while the bursts were counted.
        timing = self.timing()
        span = timing.travel_seconds[axis] / timing.seconds_per_unit
        low, high = self._seen[axis]
        pose = min(max(self.pose[axis] + units, high - span), low + span)
        self.pose[axis] = pose
        self._seen[axis] = [min(low, pose), max(high, pose)]

    async def _pause(self, sent: float) -> None:
        await asyncio.sleep(max(0.0, sent + self.timing().repeat_interval - time.monotonic()))

    def _pose_changed(self) -> None:
        if self._on_pose:
            try:
                self._on_pose(self.pose[0], self.pose[1])
            except Exception:
                logger.warning("Could not store the camera position", exc_info=True)

    async def _interrupt(self) -> None:
        """End the hold or move that is running. Never sends Stop: the motor halts after its last burst."""
        task, self._mover, self._hold = self._mover, None, None
        if task and not task.done():
            task.cancel()
            await asyncio.wait([task])

    async def continuous_move(self, pan_velocity: float, tilt_velocity: float) -> None:
        """Start (or redirect) a held move: ContinuousMove repeats until stop() or MAX_HOLD. Returns at once."""
        x, y = (max(-1.0, min(1.0, float(v))) if math.isfinite(v) else 0.0 for v in (pan_velocity, tilt_velocity))
        if x == 0 and y == 0:
            await self.stop()
            return
        async with self._mover_lock():
            deadline = time.monotonic() + self.timing().max_hold
            hold = self._hold
            if hold and self._mover and not self._mover.done():
                hold.x, hold.y, hold.deadline = x, y, deadline  # a new direction while held keeps the chain going
                return
            await self._interrupt()
            self._hold = _Hold(x, y, deadline)
            self._mover = asyncio.create_task(self._run_hold(self._hold), name=f"gwell-hold-{self.host}")

    async def _run_hold(self, hold: _Hold) -> None:
        failures = 0
        try:
            while time.monotonic() < hold.deadline:
                try:
                    await self._send(hold.x, hold.y)
                    failures = 0
                except Exception as exc:
                    failures += 1
                    logger.warning("ContinuousMove failed: %s", exc or type(exc).__name__)
                    if failures >= MAX_FAILURES:
                        break
                await self._pause(self._last_sent)
        finally:
            self._pose_changed()

    async def stop(self) -> None:
        async with self._mover_lock():
            await self._interrupt()

    def close(self) -> None:
        """The registry replaced this client: end its hold or move so it cannot outlive it."""
        if self._mover and not self._mover.done():
            self._mover.cancel()
        self._mover, self._hold = None, None
        super().close()

    async def relative_move(self, pan: float, tilt: float) -> tuple[float, float]:
        """Emulated RelativeMove. Returns the (pan, tilt) units the camera was driven for, which is also
        kept in last_move. Raises MoveTooSmall when the larger component is below one burst.
        """
        size, burst = max(abs(pan), abs(tilt)), self.timing().burst_units
        if 0 < size < burst * 0.999:
            raise MoveTooSmall(f"The camera cannot move less than one burst ({burst:.3f} units)")
        return await self._drive(float(pan), float(tilt))

    async def _drive(self, pan: float, tilt: float) -> tuple[float, float]:
        """Run an emulated move as the client's mover, so a held move or Stop from Frigate interrupts it."""
        async with self._mover_lock():
            await self._interrupt()
            task = asyncio.create_task(self._emulate(pan, tilt), name=f"gwell-move-{self.host}")
            self._mover = task
        try:
            return await task
        except asyncio.CancelledError:
            current = asyncio.current_task()
            if current is not None and current.cancelling():
                raise  # our caller was cancelled (awaiting the task cancelled it as well)
            raise CameraCommandError("The move was interrupted by another command") from None
        finally:
            if self._mover is task:
                self._mover = None

    def _next_call(self, sent: float, timing: BurstTiming) -> float:
        """When the next call of an emulated move goes out (monotonic time). On a model whose calls merge
        into the running burst, not before that burst has ended, or the call would be lost.
        """
        earliest = max(sent + timing.repeat_interval, time.monotonic())
        return earliest if timing.extends else max(earliest, self._motor_until + timing.call_margin)

    async def _emulate(self, pan: float, tilt: float) -> tuple[float, float]:
        timing = self.timing()
        burst, per_unit = timing.burst_units, timing.seconds_per_unit
        moved = [0.0, 0.0]
        try:
            for axis, units in enumerate((pan, tilt)):
                if abs(units) < burst / 2:
                    continue  # the smaller axis of a diagonal move, too small for even one burst
                wanted = min(max(abs(units), burst) * per_unit, timing.max_hold)
                direction = math.copysign(1.0, units)
                velocity = (direction, 0.0) if axis == 0 else (0.0, direction)
                if not timing.extends:  # a burst still running (a hold just ended) would swallow the first call
                    await asyncio.sleep(max(0.0, self._motor_until + timing.call_margin - time.monotonic()))
                # Count motor time the same way the pose does, so gaps between bursts (calls slower than a
                # burst) are not taken for movement.
                sent, answered, total = await self._send(*velocity)
                moved[axis] = direction * total / per_unit
                while True:
                    next_call = self._next_call(sent, timing)
                    gain = self._covered(next_call + (answered - sent), timing)
                    if total + gain - wanted > wanted - total:
                        break  # one more burst would overshoot by more than stopping now undershoots
                    await asyncio.sleep(max(0.0, next_call - time.monotonic()))
                    sent, answered, covered = await self._send(*velocity)
                    total += covered
                    moved[axis] = direction * total / per_unit
                await asyncio.sleep(max(0.0, self._motor_until - time.monotonic()))
        finally:
            self.last_move = (moved[0], moved[1])
            self._pose_changed()
        return moved[0], moved[1]

    def set_pose(self, pan: float, tilt: float) -> None:
        """Correct the dead-reckoned position, for example after alignment confirmed where the camera is."""
        self.pose = [float(pan), float(tilt)]
        self._seen = [[p, p] for p in self.pose]
        self._pose_changed()

    async def goto_preset(self, token: str) -> None:
        """Virtual preset: move open loop from the dead-reckoned position to the preset's stored position."""
        target = self._preset_pose(token) if self._preset_pose else None
        if target is None:
            raise CameraCommandError(f"Preset {token} has no stored position")
        for _ in range(3):  # a long move is capped at max_hold per axis: go on until within half a burst
            pan, tilt = target[0] - self.pose[0], target[1] - self.pose[1]
            if max(abs(pan), abs(tilt)) < self.timing().burst_units / 2:
                break
            await self._drive(pan, tilt)

    # -- images -----------------------------------------------------------------------------
    async def snapshot(self) -> np.ndarray:
        return ptz_lens(await super().snapshot())
