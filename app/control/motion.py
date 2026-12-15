"""Relative moves that also work on cameras which refuse small moves.

A Tapo rejects any RelativeMove whose largest component is 0.01 or less (ONVIF fault InvalidArgVal),
roughly 14 px of picture shift, but fine alignment needs smaller corrections than that. When a move
is too small for the camera, it is made as two accepted moves along the dominant axis:

    back off by m (away from the target), then go forward by m + the wanted amount

The net movement is the wanted amount and the final approach always comes from the same side, which
keeps the aligner's gear-slack (backlash) compensation valid: the two reversals cancel out.

The limit is learned from the camera's own refusals, so nothing about a particular model is assumed.

A camera with a move quantum (client.move_quantum > 0) moves only in whole steps of that size, so two
steps cannot make a net move smaller than one. There a move below one quantum becomes one quantum, or
nothing when it is below half of one.
"""

import asyncio
import logging

from app.camera.base import CameraClient, CameraCommandError, MoveTooSmall

logger = logging.getLogger(__name__)

COMPOSITE_PAUSE = 0.8  # seconds between the back-off and the forward move (tests set this to 0)
FIRST_GUESS = 0.002  # used when a camera refuses a move but has never accepted a small one
MAX_MIN_COMMAND = 0.1  # beyond this a refusal is not about size: report it


def _known_min(client: CameraClient) -> float:
    return float(getattr(client, "min_command", 0.0) or 0.0)


def _learn(client: CameraClient, refused_size: float) -> float:
    """A move of refused_size was refused: raise the camera's known minimum above it."""
    new_min = max(_known_min(client) * 1.25, refused_size * 1.25, FIRST_GUESS)
    if new_min > MAX_MIN_COMMAND:
        return 0.0
    client.min_command = new_min
    logger.info("Camera refuses moves this small; using two-step moves below %.4f units", new_min)
    return new_min


async def move_by(client: CameraClient, pan: float, tilt: float) -> int:
    """Move by (pan, tilt) ONVIF units. Returns how many camera commands were sent."""
    pan, tilt = float(pan), float(tilt)
    size = max(abs(pan), abs(tilt))
    if size == 0:
        return 0
    quantum = float(getattr(client, "move_quantum", 0.0) or 0.0)
    if quantum > 0 and size < quantum:
        if size < quantum / 2:
            return 0
        scale = quantum / size  # the dominant axis becomes one quantum, the other keeps its proportion
        pan, tilt = pan * scale, tilt * scale
        size = quantum
    for _ in range(16):  # at most a handful in practice; only a camera that refuses every move uses them all
        minimum = _known_min(client)
        try:
            if size >= minimum:
                await client.relative_move(pan, tilt)
                return 1
            return await _two_step(client, pan, tilt, minimum)
        except MoveTooSmall as exc:
            refused = size if size >= minimum else minimum
            if not _learn(client, refused):
                raise MoveTooSmall(
                    f"{exc}. Even a move of {refused:.3f} units was refused, so this is not about the move size."
                ) from exc
    raise MoveTooSmall("The camera kept refusing small moves")


async def _two_step(client: CameraClient, pan: float, tilt: float, minimum: float) -> int:
    axis = 0 if abs(pan) >= abs(tilt) else 1
    wanted = (pan, tilt)
    direction = 1.0 if wanted[axis] > 0 else -1.0
    back = [0.0, 0.0]
    back[axis] = -direction * minimum
    forward = [pan - back[0], tilt - back[1]]
    await client.relative_move(back[0], back[1])  # if refused, nothing moved and move_by may retry
    await asyncio.sleep(COMPOSITE_PAUSE)
    try:
        await client.relative_move(forward[0], forward[1])
    except MoveTooSmall as exc:  # the back-off already happened: never retry (that would add a second one)
        raise CameraCommandError(f"The camera refused the second half of a two-step move ({exc})") from exc
    return 2
