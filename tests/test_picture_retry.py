import numpy as np
import pytest

from app.control import settle
from app.control.jobs import CancelToken, JobCancelled


class FlakyCamera:
    """Fails a few snapshots, the way a restream answers 404 while its encoder restarts."""

    def __init__(self, failures: int):
        self.failures = failures
        self.calls = 0

    async def snapshot(self) -> np.ndarray:
        self.calls += 1
        if self.calls <= self.failures:
            raise RuntimeError("cannot open the RTSP stream")
        return np.zeros((36, 64, 3), np.uint8)


@pytest.fixture(autouse=True)
def fast_retry(monkeypatch):
    monkeypatch.setattr(settle, "PICTURE_RETRY_PAUSE", 0.01)


async def test_a_short_stream_drop_is_ridden_out():
    camera = FlakyCamera(failures=2)
    frame = await settle.picture(camera, CancelToken(), retry_seconds=1.0)
    assert frame.shape == (36, 64, 3)
    assert camera.calls == 3


async def test_a_stream_that_stays_down_still_fails():
    camera = FlakyCamera(failures=1000)
    with pytest.raises(RuntimeError, match="RTSP"):
        await settle.picture(camera, CancelToken(), retry_seconds=0.05)


async def test_a_cancelled_job_does_not_retry():
    camera = FlakyCamera(failures=1000)
    token = CancelToken()
    token.cancel("stopped by the user")
    with pytest.raises(JobCancelled):
        await settle.picture(camera, token, retry_seconds=5.0)
    assert camera.calls <= 1
