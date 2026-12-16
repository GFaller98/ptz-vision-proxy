"""The last live picture of each camera, so a page can show something while the live one loads.

An RTSP-only camera needs a few seconds for its first picture (connect, then wait for a keyframe).
The dashboard shows this copy meanwhile, labelled with its age. The newest picture stays in memory;
the copy on disk (references/<camera id>/last.jpg) is written at most every WRITE_EVERY_SECONDS so
polling does not wear out an SD card, and it survives a restart. Deleting the camera removes it with
the rest of the camera's folder.
"""

import os
import threading
import time
from pathlib import Path

import cv2
import numpy as np

from app.config import get_settings

MAX_WIDTH = 1280
JPEG_QUALITY = 80
WRITE_EVERY_SECONDS = 60.0

_lock = threading.Lock()
_memory: dict[str, tuple[bytes, float]] = {}
_written: dict[str, float] = {}


def _path(camera_id: str) -> Path:
    return get_settings().references_dir / camera_id / "last.jpg"


def encode(frame: np.ndarray, width: int = MAX_WIDTH) -> bytes:
    if frame.shape[1] > width:
        frame = cv2.resize(frame, (width, int(frame.shape[0] * width / frame.shape[1])), interpolation=cv2.INTER_AREA)
    ok, data = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
    if not ok:
        raise RuntimeError("could not encode the picture")
    return data.tobytes()


def remember(camera_id: str, frame: np.ndarray) -> None:
    data, now = encode(frame), time.time()
    with _lock:
        _memory[camera_id] = (data, now)
        if now - _written.get(camera_id, 0.0) < WRITE_EVERY_SECONDS:
            return
        _written[camera_id] = now
    path = _path(camera_id)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(data)
        os.replace(tmp, path)  # a reader never sees half a file
    except OSError:
        pass  # the copy in memory still serves; a full or read-only disk must not break live pictures


def recall(camera_id: str) -> tuple[bytes, float] | None:
    """(JPEG bytes, when it was taken as a Unix time), or None."""
    with _lock:
        item = _memory.get(camera_id)
    if item is not None:
        return item
    path = _path(camera_id)
    try:
        return path.read_bytes(), path.stat().st_mtime
    except OSError:
        return None


def forget(camera_id: str) -> None:
    with _lock:
        _memory.pop(camera_id, None)
        _written.pop(camera_id, None)


def forget_all() -> None:
    with _lock:
        _memory.clear()
        _written.clear()
