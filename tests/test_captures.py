import httpx
import pytest

from app.api import routes
from app.control import settle
from app.main import app
from app.runtime import jobs, proxies


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(settle, "POLL_INTERVAL", 0.0)
    monkeypatch.setattr("app.control.references.STABILITY_DELAY", 0.0)
    routes._captures.clear()
    routes._alignment_captures.clear()


async def test_alignment_polling_never_evicts_a_capture_the_user_is_saving():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        cameras = []
        try:
            for index in range(3):
                created = await client.post("/api/cameras", json={
                    "name": f"Sim {index}", "adapter_type": "simulation", "proxy_port": 2161 + index})
                assert created.status_code == 201, created.text
                camera = created.json()["camera"]
                cameras.append(camera)
                preset_id = camera["presets"][0]["id"]
                capture = (await client.post(f"/api/presets/{preset_id}/capture")).json()
                saved = await client.post(f"/api/presets/{preset_id}/references", json={"capture_id": capture["capture_id"]})
                assert saved.status_code == 200, saved.text

            # The user takes a picture of another preset and keeps the dialog open...
            pending_preset = cameras[0]["presets"][1]["id"]
            pending = (await client.post(f"/api/presets/{pending_preset}/capture")).json()

            # ...while the dashboard polls alignment for every camera.
            for round_ in range(10):
                camera = cameras[round_ % 3]
                status = (await client.get(f"/api/cameras/{camera['id']}/alignment")).json()
                assert status["state"] in {"measured", "no_match"}, status
                image = await client.get(status["capture_url"])
                assert image.status_code == 200 and image.headers["content-type"] == "image/jpeg"

            assert all(len(pool) <= routes.ALIGNMENT_CAPTURES_PER_CAMERA for pool in routes._alignment_captures.values())
            assert (await client.get(pending["capture_url"])).status_code == 200
            saved = await client.post(f"/api/presets/{pending_preset}/references",
                                      json={"capture_id": pending["capture_id"]})
            assert saved.status_code == 200, saved.text
            assert len(saved.json()["reference_list"]) == 1
        finally:
            for camera in cameras:
                await jobs.cancel(camera["id"], "test end", wait=True)
                await proxies.stop_camera(camera["id"])


async def test_test_connection_can_return_a_small_preview():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        plain = (await client.post("/api/cameras/test", json={"adapter_type": "simulation"})).json()
        assert plain["image"]["ok"] is True and plain["image"]["preview"] is None
        result = (await client.post("/api/cameras/test", json={"adapter_type": "simulation", "preview": True})).json()
        assert result["image"]["preview"].startswith("data:image/jpeg;base64,")
        assert result["image"]["width"] > 0


async def test_unknown_driver_is_a_readable_422():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        response = await client.post("/api/cameras", json={"name": "X", "adapter_type": "acme", "proxy_port": 2170})
        assert response.status_code == 422
        assert "Unknown camera model" in response.text
