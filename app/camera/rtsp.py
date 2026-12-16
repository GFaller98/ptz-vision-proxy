"""Pictures from an RTSP stream.

Opening a new stream for every picture does not work on a Tapo: after a few quick open/close
cycles it refuses new sessions, and the first frames of a session can be smeared (decoded before
a keyframe arrived). Over UDP, which OpenCV uses by default, packets get lost through Docker's
network translation and frames come out damaged.

So while the app is working with a camera it keeps ONE connection, over TCP, reads it continuously
and hands out the newest frame, and closes it again after IDLE_SECONDS without requests.

OpenCV holds one process-wide lock while FFmpeg opens and probes a stream. FFmpeg probes for 5 s by
default, so six cameras opening together took about 35 s and most pictures timed out. A short probe
keeps that lock to about a second; the wait for the first keyframe then happens in grab(), outside it.

A stream joined between keyframes can start with packets that do not decode (the Gwell E27 does
this every time). grab() returns False for those, so a failed grab only ends the connection when no
grab has worked for GRAB_FAILURE_SECONDS.

Reading must not stop (H.264 frames depend on the ones before), but turning a frame into a picture
(colour conversion + copy) is half the CPU cost, so that only happens while someone is waiting for one.
"""

import os

# Must be set before OpenCV opens its first FFmpeg capture. Applies to every RTSP stream we open.
CAPTURE_OPTIONS = "rtsp_transport;tcp|analyzeduration;500000|probesize;65536"
os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", CAPTURE_OPTIONS)

import logging  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402

import cv2  # noqa: E402
import numpy as np  # noqa: E402

logger = logging.getLogger(__name__)

OPEN_TIMEOUT_MS = 8000
IDLE_SECONDS = 15.0  # close the stream when nobody asked for a picture for this long (jobs ask every few s)
WARMUP_SECONDS = 1.0  # frames this soon after connecting may predate the first keyframe
FRESH_DELAY = 0.15  # a picture must have arrived after it was asked for (settle.py handles the camera's reaction time)
SINGLE_FRAME_SECONDS = 8.0  # the connection test waits this long for a keyframe
GRAB_FAILURE_SECONDS = 3.0  # failed grabs for this long (or one that timed out) mean the stream is gone


def _open(url: str):
    return cv2.VideoCapture(url, cv2.CAP_FFMPEG, [
        cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, OPEN_TIMEOUT_MS,
        cv2.CAP_PROP_READ_TIMEOUT_MSEC, OPEN_TIMEOUT_MS,
    ])


def single_frame(url: str) -> np.ndarray:
    """One picture from a short-lived connection (for the connection test)."""
    capture = _open(url)
    try:
        if not capture.isOpened():
            raise RuntimeError("cannot open the RTSP stream")
        frame, started = None, time.monotonic()
        while time.monotonic() - started < SINGLE_FRAME_SECONDS:
            ok, current = capture.read()
            if not ok or current is None:
                continue  # nothing decodable before the first keyframe yet
            frame = current
            if time.monotonic() - started >= WARMUP_SECONDS:
                break
        if frame is None:
            raise RuntimeError("the RTSP stream returned no frame")
        return frame
    finally:
        capture.release()


class RtspReader:
    """Keeps one connection open while pictures are being requested; thread-safe."""

    def __init__(self, url: str, opener=_open) -> None:
        self.url = url
        self._opener = opener
        self._cond = threading.Condition()
        self._frame: np.ndarray | None = None
        self._frame_at = 0.0
        self._last_request = 0.0
        self._waiting = 0  # callers inside frame(); frames are only converted while this is > 0
        self._error: str | None = None
        self._thread: threading.Thread | None = None
        self._closed = False

    def frame(self, timeout: float = 12.0) -> np.ndarray:
        requested = time.monotonic()
        with self._cond:
            self._last_request = requested
            if self._thread is None:
                self._thread = threading.Thread(target=self._run, name="rtsp-reader", daemon=True)
                self._thread.start()
            self._waiting += 1
            try:
                fresh = self._cond.wait_for(lambda: self._frame_at >= requested + FRESH_DELAY, timeout)
            finally:
                self._waiting -= 1
            if not fresh or self._frame is None:
                raise RuntimeError(self._error or f"no picture from the RTSP stream within {timeout:.0f} s")
            return self._frame.copy()

    def close(self) -> None:
        with self._cond:
            self._closed = True

    def _idle(self) -> bool:
        return self._closed or time.monotonic() - self._last_request > IDLE_SECONDS

    def _run(self) -> None:
        backoff = 1.0
        try:
            while True:
                with self._cond:
                    if self._idle():
                        self._thread = None
                        return
                capture = self._opener(self.url)
                if not capture.isOpened():
                    capture.release()
                    with self._cond:
                        self._error = "cannot open the RTSP stream (wrong URL, or the camera allows no more viewers)"
                    time.sleep(backoff)
                    backoff = min(backoff * 2, 8.0)
                    continue
                backoff, opened = 1.0, time.monotonic()
                last_grab = opened
                try:
                    while not self._idle():
                        ok = capture.grab()  # decode only; keeps the stream in step
                        now = time.monotonic()
                        if not ok:
                            if now - last_grab < GRAB_FAILURE_SECONDS:
                                continue  # an undecodable packet before the next keyframe
                            with self._cond:
                                self._error = "the RTSP stream stopped sending pictures"
                            break
                        last_grab = now
                        if now - opened < WARMUP_SECONDS:
                            continue
                        with self._cond:
                            wanted = self._waiting > 0
                        if not wanted:
                            continue
                        ok, frame = capture.retrieve()
                        if not ok or frame is None:
                            continue
                        with self._cond:
                            self._frame, self._frame_at, self._error = frame, now, None
                            self._cond.notify_all()
                finally:
                    capture.release()
        except Exception:  # pragma: no cover - never let the reader thread die silently
            logger.exception("RTSP reader crashed")
            with self._cond:
                self._error = "the RTSP reader crashed; see the log"
                self._thread = None
