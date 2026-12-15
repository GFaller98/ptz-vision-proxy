"""Wait until the camera has finished a move and the picture is usable again.

Tapo cameras never report IDLE, so we watch the image. Measured on a real Tapo over RTSP:

  * nothing changes in the stream for 1.1–1.8 s after a move command (motor start + stream delay);
  * the move itself shows for ~0.3 s;
  * afterwards the picture is blurry and blocky (sharpness ~10 % of normal) and recovers over 1–3 s
    while the video encoder rebuilds quality.

Taking "two frames without movement" as the signal would accept the picture from *before* the move,
or a smeared one right after it. So a frame counts only when

  1. the move has been seen and has stopped, or — for moves too small to see — the camera's reaction
     time (client.motion_latency) has passed, and
  2. the picture is still across consecutive frames, and
  3. it is sharp again: close to the last settled sharpness, or its sharpness has stopped improving.
"""

import asyncio
import time

import cv2
import numpy as np

from app.camera.base import CameraClient
from app.control.jobs import CancelToken

STILL_SHIFT_PX = 0.35  # at 320 px wide (≈1.4 px at 1280, ≈2 px at 1920)
MOVING_SHIFT_PX = 1.0
POLL_INTERVAL = 0.15  # seconds between frames while waiting (tests set 0)
SHARP_FRACTION = 0.8  # of the last settled sharpness
PLATEAU_FRAMES = 5  # sharpness of the last 5 frames within 4 % of each other = "no longer improving"
PLATEAU_SPREAD = 1.04
DEFAULT_MOTION_LATENCY = 2.5  # real cameras; the simulator reports 0


def _small(frame: np.ndarray) -> np.ndarray:
    grey = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
    small = cv2.resize(grey, (320, int(320 * grey.shape[0] / grey.shape[1])), interpolation=cv2.INTER_AREA)
    return cv2.GaussianBlur(small, (0, 0), 1.0).astype(np.float32)


def sharpness(frame: np.ndarray) -> float:
    grey = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
    if grey.shape[1] > 960:
        grey = cv2.resize(grey, (960, int(960 * grey.shape[0] / grey.shape[1])), interpolation=cv2.INTER_AREA)
    return float(cv2.Laplacian(grey, cv2.CV_32F).var())


def camera_shift(a: np.ndarray, b: np.ndarray) -> float:
    """How far the whole picture moved between two small frames. Moving leaves don't count."""
    window = cv2.createHanningWindow((a.shape[1], a.shape[0]), cv2.CV_32F)
    (dx, dy), _ = cv2.phaseCorrelate(a, b, window)
    return float(np.hypot(dx, dy))


async def wait_until_still(
    client: CameraClient,
    min_seconds: float,
    timeout_seconds: float,
    cancel: CancelToken | None = None,
    interval: float | None = None,
) -> np.ndarray:
    """Return the first usable frame after the camera has finished moving (or the last one at timeout)."""
    interval = POLL_INTERVAL if interval is None else interval
    latency = float(getattr(client, "motion_latency", DEFAULT_MOTION_LATENCY))
    baseline = getattr(client, "settled_sharpness", None)
    started = time.monotonic()

    async def wait(awaitable):  # interruptible by a cancel request
        return await cancel.wait(awaitable) if cancel else await awaitable

    if min_seconds > 0:
        await wait(asyncio.sleep(min_seconds))
    frame = await wait(client.snapshot())
    previous = _small(frame)
    sharp_history = [sharpness(frame)]
    saw_motion, still_frames = False, 0
    deadline = started + max(timeout_seconds, min_seconds + latency + 1.0)
    while time.monotonic() < deadline:
        if interval > 0:
            await wait(asyncio.sleep(interval))
        frame = await wait(client.snapshot())
        current = _small(frame)
        shift = camera_shift(previous, current) if current.shape == previous.shape else MOVING_SHIFT_PX * 10
        previous = current
        sharp = sharpness(frame)
        sharp_history = (sharp_history + [sharp])[-PLATEAU_FRAMES:]
        if shift >= MOVING_SHIFT_PX:
            saw_motion, still_frames = True, 0
            continue
        still_frames = still_frames + 1 if shift < STILL_SHIFT_PX else 0
        reacted = saw_motion or time.monotonic() - started >= latency
        if still_frames < 2 or not reacted:
            continue
        plateau = len(sharp_history) == PLATEAU_FRAMES and max(sharp_history) <= min(sharp_history) * PLATEAU_SPREAD
        if (baseline and sharp >= SHARP_FRACTION * baseline) or plateau:
            client.settled_sharpness = sharp
            return frame
    return frame


async def seconds_until_motion(
    client: CameraClient,
    baseline: np.ndarray,
    sent_at: float,
    timeout_seconds: float,
    cancel: CancelToken | None = None,
) -> float | None:
    """Seconds from sent_at (a monotonic time) until the picture first differs from the still baseline frame.

    Polls frames until the whole picture has shifted by MOVING_SHIFT_PX or more. Returns None when no
    shift shows within timeout_seconds. The time is taken when the moved frame arrives, so it includes
    the frame's own transfer time.
    """
    async def wait(awaitable):
        return await cancel.wait(awaitable) if cancel else await awaitable

    still = _small(baseline)
    while time.monotonic() - sent_at < timeout_seconds:
        current = _small(await wait(client.snapshot()))
        if current.shape != still.shape or camera_shift(still, current) >= MOVING_SHIFT_PX:
            return time.monotonic() - sent_at
        if POLL_INTERVAL > 0:
            await wait(asyncio.sleep(POLL_INTERVAL))
    return None
