import threading
import time

import numpy as np
import pytest

from app.camera import rtsp
from app.camera.rtsp import RtspReader


class FakeCapture:
    """Delivers numbered frames every 20 ms, like a camera stream."""

    opened = 0

    def __init__(self, fail_open: bool = False) -> None:
        FakeCapture.opened += 1
        self._ok = not fail_open
        self.count = 0
        self.released = threading.Event()

    def isOpened(self):  # noqa: N802 - OpenCV's name
        return self._ok

    def grab(self):
        time.sleep(0.02)
        self.count += 1
        return True

    def retrieve(self):
        self.retrieved = getattr(self, "retrieved", 0) + 1
        return True, np.full((4, 4, 3), self.count % 250, np.uint8)

    def read(self):
        self.grab()
        return self.retrieve()

    def release(self):
        self.released.set()


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(rtsp, "WARMUP_SECONDS", 0.1)
    monkeypatch.setattr(rtsp, "FRESH_DELAY", 0.05)
    monkeypatch.setattr(rtsp, "IDLE_SECONDS", 0.4)
    FakeCapture.opened = 0


def test_one_connection_serves_many_pictures_and_closes_when_idle():
    captures = []

    def opener(url):
        captures.append(FakeCapture())
        return captures[-1]

    reader = RtspReader("rtsp://x", opener)
    frames = [reader.frame(timeout=2) for _ in range(5)]
    assert len(captures) == 1  # no reconnect per picture (a Tapo refuses that after a few)
    assert len({int(f[0, 0, 0]) for f in frames}) == 5  # each request got a newer frame
    assert captures[0].released.wait(2)  # idle -> stream closed
    reader.frame(timeout=2)  # and reopened on demand
    assert len(captures) == 2


def test_warmup_frames_are_skipped():
    capture = FakeCapture()
    reader = RtspReader("rtsp://x", lambda url: capture)
    start = time.monotonic()
    reader.frame(timeout=2)
    assert time.monotonic() - start >= rtsp.WARMUP_SECONDS
    reader.close()


def test_unreachable_stream_reports_a_clear_error():
    reader = RtspReader("rtsp://x", lambda url: FakeCapture(fail_open=True))
    with pytest.raises(RuntimeError, match="cannot open the RTSP stream"):
        reader.frame(timeout=0.5)
    reader.close()


def test_frames_are_only_converted_while_someone_waits():
    captures = []

    def opener(url):
        captures.append(FakeCapture())
        return captures[-1]

    reader = RtspReader("rtsp://x", opener=opener)
    reader.frame(timeout=2)
    converted = getattr(captures[0], "retrieved", 0)
    grabbed = captures[0].count
    time.sleep(0.3)  # stream stays open (not idle yet) but nobody is waiting
    assert captures[0].count > grabbed + 5  # still reading, so the stream stays in step
    assert getattr(captures[0], "retrieved", 0) == converted  # but no picture was made
    reader.close()
