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
     (a caller whose move should show passes the frame from before it: then only a picture that moved
     away from it counts, or a still one after motion_wait seconds, because the delay through a
     re-encoder varies and a late move would otherwise read as none and the next one as double)
  2. the picture is still across consecutive frames, and
  3. it is sharp again: close to the last settled sharpness, or its sharpness has stopped improving.
"""

import asyncio
import logging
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
# A picture stream can drop for a few seconds, for example while an ffmpeg re-encoder in front of go2rtc
# restarts. Jobs keep asking for this long before they give up on the picture.
PICTURE_RETRY_SECONDS = 30.0
PICTURE_RETRY_PAUSE = 2.0

logger = logging.getLogger(__name__)


async def picture(client: CameraClient, cancel: CancelToken | None = None,
                  retry_seconds: float | None = None) -> np.ndarray:
    """client.snapshot(), retried while the stream is briefly gone. Cancel requests still stop it at once."""
    limit = PICTURE_RETRY_SECONDS if retry_seconds is None else retry_seconds
    started = time.monotonic()
    while True:
        try:
            return await (cancel.wait(client.snapshot()) if cancel else client.snapshot())
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            if cancel is not None and getattr(cancel, "cancelled", False):
                raise
            if time.monotonic() - started + PICTURE_RETRY_PAUSE > limit:
                raise
            logger.warning("No picture from the camera (%s); trying again", exc)
            await (cancel.wait(asyncio.sleep(PICTURE_RETRY_PAUSE)) if cancel else asyncio.sleep(PICTURE_RETRY_PAUSE))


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
    moved_from: np.ndarray | None = None,
    motion_wait: float | None = None,
) -> np.ndarray:
    """Return the first usable frame after the camera has finished moving (or the last one at timeout).

    moved_from is the still frame from before a move that should show in the pictures. A frame then counts
    only once the picture has moved away from it and stopped. If it has not moved after motion_wait seconds
    (default: the whole timeout), the still frame is returned: the camera did not move (gear slack, an end
    stop). Once motion is seen, the wait may run up to half the timeout past that moment, so a late move can
    still settle. Without moved_from, a frame also counts once client.motion_latency has passed without motion.
    """
    interval = POLL_INTERVAL if interval is None else interval
    latency = float(getattr(client, "motion_latency", DEFAULT_MOTION_LATENCY))
    origin = _small(moved_from) if moved_from is not None else None
    reaction = latency if origin is None else (timeout_seconds if motion_wait is None else motion_wait)
    baseline = getattr(client, "settled_sharpness", None)
    started = time.monotonic()

    async def wait(awaitable):  # interruptible by a cancel request
        return await cancel.wait(awaitable) if cancel else await awaitable

    if min_seconds > 0:
        await wait(asyncio.sleep(min_seconds))
    frame = await picture(client, cancel)
    previous = _small(frame)
    sharp_history = [sharpness(frame)]
    saw_motion, still_frames = _moved_away(origin, previous), 0
    deadline = started + max(timeout_seconds, min_seconds + latency + 1.0)
    extended = False
    while time.monotonic() < deadline:
        if origin is not None and saw_motion and not extended:
            # A move that shows late still has to stop and get sharp again (1-3 s after a re-encoder):
            # give it that time from when it showed, so the frame returned is not one from mid-move.
            deadline, extended = max(deadline, time.monotonic() + timeout_seconds / 2), True
        if interval > 0:
            await wait(asyncio.sleep(interval))
        frame = await picture(client, cancel)
        current = _small(frame)
        shift = camera_shift(previous, current) if current.shape == previous.shape else MOVING_SHIFT_PX * 10
        previous = current
        saw_motion = saw_motion or _moved_away(origin, current)
        sharp = sharpness(frame)
        sharp_history = (sharp_history + [sharp])[-PLATEAU_FRAMES:]
        if shift >= MOVING_SHIFT_PX:
            saw_motion, still_frames = True, 0
            continue
        still_frames = still_frames + 1 if shift < STILL_SHIFT_PX else 0
        reacted = saw_motion or time.monotonic() - started >= reaction
        if still_frames < 2 or not reacted:
            continue
        plateau = len(sharp_history) == PLATEAU_FRAMES and max(sharp_history) <= min(sharp_history) * PLATEAU_SPREAD
        if (baseline and sharp >= SHARP_FRACTION * baseline) or plateau:
            client.settled_sharpness = sharp
            return frame
    return frame


def _moved_away(origin: np.ndarray | None, current: np.ndarray) -> bool:
    if origin is None:
        return False
    return current.shape != origin.shape or camera_shift(origin, current) >= MOVING_SHIFT_PX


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
        current = _small(await picture(client, cancel))
        if current.shape != still.shape or camera_shift(still, current) >= MOVING_SHIFT_PX:
            return time.monotonic() - sent_at
        if POLL_INTERVAL > 0:
            await wait(asyncio.sleep(POLL_INTERVAL))
    return None
