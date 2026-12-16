import time

import httpx
import pytest

from app.camera import last_picture
from app.main import app


@pytest.fixture(autouse=True)
def no_throttle(monkeypatch):
    monkeypatch.setattr(last_picture, "WRITE_EVERY_SECONDS", 0.0)
    last_picture.forget_all()


async def test_last_picture_is_kept_after_a_live_picture():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        login = await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        assert login.status_code == 303
        created = await client.post("/api/cameras", json={"name": "Lp", "adapter_type": "simulation", "proxy_port": 2161})
        camera_id = created.json()["camera"]["id"]
        try:
            before = await client.get(f"/api/cameras/{camera_id}/snapshot/last")
            assert before.status_code == 404  # no live picture and no saved view yet

            started = time.time()
            assert (await client.get(f"/api/cameras/{camera_id}/snapshot?w=640")).status_code == 200
            last = await client.get(f"/api/cameras/{camera_id}/snapshot/last?w=320")
            assert last.status_code == 200
            assert last.headers["content-type"] == "image/jpeg"
            assert last.headers["x-picture-source"] == "last_live"
            assert float(last.headers["x-captured-at"]) >= started - 1

            # It survives a restart: the in-memory copy is gone, the file stays.
            last_picture.forget_all()
            again = await client.get(f"/api/cameras/{camera_id}/snapshot/last")
            assert again.status_code == 200
            assert again.headers["x-picture-source"] == "last_live"
        finally:
            await client.delete(f"/api/cameras/{camera_id}")


def test_writes_are_throttled(monkeypatch, tmp_path):
    import numpy as np

    monkeypatch.setattr(last_picture, "WRITE_EVERY_SECONDS", 60.0)
    path = tmp_path / "cam" / "last.jpg"
    monkeypatch.setattr(last_picture, "_path", lambda camera_id: path)
    frame = np.zeros((90, 160, 3), np.uint8)
    last_picture.remember("cam", frame)
    first = path.stat().st_mtime_ns
    last_picture.remember("cam", frame + 50)
    assert path.stat().st_mtime_ns == first  # the disk copy waits; memory has the newest
    data, _ = last_picture.recall("cam")
    assert data
