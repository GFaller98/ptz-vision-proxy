"""XiongMai (iCSee) ONVIF client: the generic zeep client, with RelativeMove emulated by ContinuousMove and Stop.

What the camera does (XM535 sold as iCSee "A28b", firmware V5.07.X02.000A07F3.10010.346532.S.ONVIF 21.06):

  * GetProfiles, GetPresets, GotoPreset, SetPreset, RemovePreset, ContinuousMove and Stop work like on any
    ONVIF camera. ContinuousMove runs the motor until Stop.
  * RelativeMove makes the camera close the TCP connection without moving, and its ONVIF server then stops
    answering for a few seconds. This client never sends it.
  * GetStatus answers, but always with x=-1 y=-1 and MoveStatus IDLE. That is not a position, so discover()
    reports status as unsupported and never asks. AbsoluteMove is not used: there is no real position.

Units. A move of 1.0 unit is SECONDS_PER_UNIT seconds of ContinuousMove at PULSE_SPEED. relative_move runs the
motor for |units| * SECONDS_PER_UNIT seconds, pan first and then tilt, and stops it with Stop. The time between
the two commands cannot be made exact, so the shortest pulse is MIN_PULSE: move_quantum is set to it, and
app.control.motion rounds smaller moves up to one pulse or drops them.

Measured on two units (sub stream, 640 px wide, speed 0.5, Stop sent after the pulse):

  * pan: 0.05 s moves about 12 px, 0.1 s about 20 px, 0.2 s about 29 px (the motor ramps up, so short
    pulses are not proportional);
  * tilt: 0.05 s is unreliable (0 to 6 px), 0.1 s moves about 28 px, 0.2 s about 68 px;
  * the camera's own GotoPreset lands within about 4 px of where the preset was saved;
  * the delay before a move shows in the pictures depends on the stream: about 4.5 s through a go2rtc
    restream of an ffmpeg re-encoder. Calibration measures it.

MIN_PULSE is 0.1 s, the shortest pulse that moves both axes every time.
"""

import asyncio
import logging
import math
import time

import numpy as np

from app.camera.base import CameraCommandError, Capabilities, MoveTooSmall
from app.camera.onvif.client import OnvifCameraClient
from app.camera.pictures import ptz_lens

logger = logging.getLogger(__name__)

MOTION_LATENCY = 2.5  # seconds before a move shows in the pictures; calibration measures the real value
PULSE_SPEED = 0.5  # ContinuousMove velocity of an emulated move (the camera's DefaultPTZSpeed)
SECONDS_PER_UNIT = 10.0  # one unit of relative move = this many seconds at PULSE_SPEED
MIN_PULSE = 0.1  # shortest ContinuousMove-to-Stop time that moves both axes reliably, in seconds
# The camera reports DefaultPTZTimeout PT5S. Whether it ends a ContinuousMove after that is unknown, so one
# pulse stays below it and longer moves are made of several pulses.
MAX_PULSE = 4.0
MAX_MOVE = 20.0  # seconds of motor per axis for one relative_move, at most
STOP_ATTEMPTS = 2  # a Stop that fails is sent once more: a lost Stop leaves the motor running


def pulse_units() -> float:
    """The smallest move an emulated RelativeMove makes, in units: one MIN_PULSE."""
    return MIN_PULSE / SECONDS_PER_UNIT


def _failure(future: asyncio.Future) -> BaseException | None:
    if not future.done() or future.cancelled():
        return None
    return future.exception()


class XiongMaiCameraClient(OnvifCameraClient):
    def __init__(self, *args, motion_latency: float = MOTION_LATENCY, **kwargs) -> None:
        super().__init__(*args, motion_latency=motion_latency, **kwargs)
        self.move_quantum = pulse_units()
        self.min_command = self.move_quantum  # the smallest move relative_move accepts
        self.last_move: tuple[float, float] = (0.0, 0.0)  # what the last relative_move drove, estimated
        self._locks: dict[asyncio.AbstractEventLoop, asyncio.Lock] = {}
        self._mover: asyncio.Task | None = None  # the emulated move that is running

    def _mover_lock(self) -> asyncio.Lock:
        """Held while the running move is replaced or ended, so two moves never drive the motor at once."""
        loop = asyncio.get_running_loop()
        lock = self._locks.get(loop)
        if lock is None:  # a client outlives a test's event loop
            self._locks = {loop: (lock := asyncio.Lock())}
        return lock

    def _capabilities(self) -> Capabilities:
        """RelativeMove is emulated, so it is reported as supported. GetStatus answers but its position is
        fixed at -1/-1, so status is reported as unsupported without asking.
        """
        config = getattr(self._profile, "PTZConfiguration", None)
        return Capabilities(
            relative_move=True,
            continuous_move=bool(getattr(config, "DefaultContinuousPanTiltVelocitySpace", None)),
            absolute_move=False,
            status=False,
        )

    # -- emulated RelativeMove --------------------------------------------------------------
    async def relative_move(self, pan: float, tilt: float) -> tuple[float, float]:
        """Emulated RelativeMove: ContinuousMove at PULSE_SPEED, a wait, then Stop. Never sends RelativeMove.

        Returns the (pan, tilt) units the motor ran for, which is also kept in last_move. Raises MoveTooSmall
        when the larger component is below one MIN_PULSE. A move that is still running is ended first, and
        interrupt() ends this one (CameraCommandError for the caller).
        """
        quantum = pulse_units()
        size = max(abs(pan), abs(tilt))
        if 0 < size < quantum * 0.999:
            raise MoveTooSmall(f"The camera cannot move less than one pulse ({quantum:.3f} units)")
        async with self._mover_lock():
            await self._end_mover()
            task = asyncio.create_task(self._emulate(float(pan), float(tilt)), name=f"xiongmai-move-{self.host}")
            self._mover = task
        try:
            return await task  # cancelling the caller cancels the task, and waits for its Stop
        except asyncio.CancelledError:
            current = asyncio.current_task()
            if current is not None and current.cancelling():
                raise  # our caller was cancelled
            raise CameraCommandError("The move was interrupted by another command") from None
        finally:
            if self._mover is task:
                self._mover = None

    async def interrupt(self) -> None:
        """End the emulated move that is running, if any. Its Stop has been sent when this returns.

        The proxy calls this before it forwards Frigate's ContinuousMove, Stop or GotoPreset, so a move made for
        alignment or a nudge cannot stop or redirect the camera after Frigate took over.
        """
        async with self._mover_lock():
            await self._end_mover()

    async def _end_mover(self) -> None:
        task, self._mover = self._mover, None
        if task and not task.done():
            task.cancel()
            await asyncio.wait([task])

    async def continuous_move(self, pan_velocity: float, tilt_velocity: float) -> None:
        await self.interrupt()
        await super().continuous_move(pan_velocity, tilt_velocity)

    async def stop(self) -> None:
        await self.interrupt()
        await super().stop()

    async def goto_preset(self, token: str) -> None:
        await self.interrupt()
        await super().goto_preset(token)

    def close(self) -> None:
        """The registry replaced this client: end its move so it cannot outlive it. The task still sends Stop."""
        if self._mover and not self._mover.done():
            self._mover.cancel()
        self._mover = None
        super().close()

    async def _emulate(self, pan: float, tilt: float) -> tuple[float, float]:
        quantum = pulse_units()
        moved = [0.0, 0.0]
        try:
            for axis, units in enumerate((pan, tilt)):
                if abs(units) < quantum / 2:
                    continue  # the smaller axis of a diagonal move, too small for even one pulse
                wanted = min(max(abs(units), quantum) * SECONDS_PER_UNIT, MAX_MOVE)
                direction = math.copysign(1.0, units)
                velocity = (direction * PULSE_SPEED, 0.0) if axis == 0 else (0.0, direction * PULSE_SPEED)
                pulses = math.ceil(wanted / MAX_PULSE - 1e-9)
                ran = 0.0
                for _ in range(pulses):
                    ran += await self._pulse(*velocity, wanted / pulses)
                    moved[axis] = direction * ran / SECONDS_PER_UNIT
        finally:
            self.last_move = (moved[0], moved[1])
        return moved[0], moved[1]

    async def _pulse(self, x: float, y: float, seconds: float) -> float:
        """ContinuousMove at (x, y), then Stop about `seconds` later. Returns the seconds the motor ran, estimated.

        Each command is taken to reach the camera half way through its round trip. Stop is always sent once
        ContinuousMove may have reached the camera, even when the caller is cancelled (an alignment stopped).
        """
        sent = time.monotonic()
        start = asyncio.ensure_future(asyncio.to_thread(self._call, lambda: self._continuous_sync(x, y), "ContinuousMove"))
        try:
            await asyncio.shield(start)
            answered = time.monotonic()
            began = (sent + answered) / 2
            # Send Stop half a round trip early, so it reaches the camera `seconds` after ContinuousMove did.
            await asyncio.sleep(max(0.0, began + seconds - (answered - began) - time.monotonic()))
        except BaseException:
            if not start.done():
                await asyncio.wait([start])  # the request is out: let it finish before stopping the motor
            if not isinstance(_failure(start), CameraCommandError):  # a refusal means the motor never started
                await self._halt(quiet=True)
            raise
        ended = await self._halt()
        return max(0.0, ended - began)

    async def _halt(self, quiet: bool = False) -> float:
        """Send Stop, once more if it fails. Returns when it reached the camera (monotonic time), estimated.

        quiet logs a failure instead of raising it, for a Stop sent while another error is on its way out.
        """
        error: Exception | None = None
        for _ in range(STOP_ATTEMPTS):
            sent = time.monotonic()
            try:
                await self._send_stop()
                return (sent + time.monotonic()) / 2
            except Exception as exc:
                error = exc
        if quiet:
            logger.warning("Stop after an emulated move failed; the camera may still be moving: %s", error)
            return time.monotonic()
        raise CameraCommandError(f"The camera did not take Stop after a move and may still be moving ({error})") from error

    async def _send_stop(self) -> None:
        """One Stop. It runs to its end even when the caller is cancelled, and the caller waits for it, so whoever
        cancelled (interrupt(), an alignment being stopped) only moves the camera after the Stop is through.
        """
        request = asyncio.ensure_future(asyncio.to_thread(self._call, self._stop_sync, "Stop"))
        try:
            await asyncio.shield(request)
        except asyncio.CancelledError:
            await asyncio.wait([request])
            if _failure(request) is not None:  # a lost Stop leaves the motor running: one more try
                await asyncio.wait([asyncio.ensure_future(asyncio.to_thread(self._call, self._stop_sync, "Stop"))])
            raise

    def _continuous_sync(self, x: float, y: float) -> None:
        self._ptz.ContinuousMove({"ProfileToken": self._token, "Velocity": {"PanTilt": {"x": float(x), "y": float(y)}}})

    def _stop_sync(self) -> None:
        self._ptz.Stop({"ProfileToken": self._token, "PanTilt": True, "Zoom": False})

    # -- images -----------------------------------------------------------------------------
    async def snapshot(self) -> np.ndarray:
        return ptz_lens(await super().snapshot())
