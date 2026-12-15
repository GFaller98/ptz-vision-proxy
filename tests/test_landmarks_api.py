"""Moving and resizing landmarks from the preset studio (PATCH /api/landmarks/{id} with a box)."""

import httpx
import pytest

from app.api import routes
from app.camera.simulator import SimulatorCameraClient
from app.control import settle
from app.main import app
from app.runtime import jobs, proxies


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(settle, "POLL_INTERVAL", 0.0)
    monkeypatch.setattr("app.control.references.STABILITY_DELAY", 0.0)
    routes._captures.clear()


@pytest.fixture
async def preset_with_landmarks():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        created = await client.post("/api/cameras", json={"name": "Porch", "adapter_type": "simulation", "proxy_port": 2191})
        assert created.status_code == 201, created.text
        camera = created.json()["camera"]
        SimulatorCameraClient.reset(camera["id"], seed=4)
        SimulatorCameraClient.state_for(camera["id"]).pose = [0.0, 0.0]
        preset_id = camera["presets"][0]["id"]
        try:
            capture = (await client.post(f"/api/presets/{preset_id}/capture")).json()
            detail = (await client.post(f"/api/presets/{preset_id}/references",
                                        json={"capture_id": capture["capture_id"]})).json()
            assert len(detail["landmark_list"]) == 3
            yield client, preset_id, detail
        finally:
            await jobs.cancel(camera["id"], "test end", wait=True)
            await proxies.stop_camera(camera["id"])


def landmark(detail, landmark_id):
    return next(m for m in detail["landmark_list"] if m["id"] == landmark_id)


async def test_moving_a_landmark_regrades_it(preset_with_landmarks):
    client, _, detail = preset_with_landmarks
    good = detail["landmark_list"][0]
    assert good["badge"] == "green"
    # The lawn band in the simulated scene is flat or repeats: the new grade says so.
    response = await client.patch(f"/api/landmarks/{good['id']}", json={"x": 0.45, "y": 0.7})
    assert response.status_code == 200, response.text
    moved = landmark(response.json(), good["id"])
    assert (moved["x"], moved["y"]) == (pytest.approx(0.45), pytest.approx(0.7))
    assert (moved["w"], moved["h"]) == (pytest.approx(good["w"]), pytest.approx(good["h"]))
    assert moved["badge"] == "red" and moved["reason"]

    # Back to where it was: green again.
    response = await client.patch(f"/api/landmarks/{good['id']}", json={"x": good["x"], "y": good["y"]})
    assert landmark(response.json(), good["id"])["badge"] == "green"


async def test_resizing_keeps_the_box_and_other_fields_still_work(preset_with_landmarks):
    client, _, detail = preset_with_landmarks
    target = detail["landmark_list"][1]
    response = await client.patch(f"/api/landmarks/{target['id']}", json={
        "x": target["x"], "y": target["y"], "w": target["w"] * 1.5, "h": target["h"] * 1.5, "label": "Gate post"})
    assert response.status_code == 200, response.text
    resized = landmark(response.json(), target["id"])
    assert resized["w"] == pytest.approx(target["w"] * 1.5) and resized["label"] == "Gate post"
    assert resized["badge"] in {"green", "yellow"}

    response = await client.patch(f"/api/landmarks/{target['id']}", json={"enabled": False})
    assert landmark(response.json(), target["id"])["enabled"] is False


@pytest.mark.parametrize(("box", "status", "words"), [
    ({"w": 0.01, "h": 0.01}, 400, "too small"),
    ({"w": 0.8}, 400, "too large"),
    ({"x": 0.95, "w": 0.1}, 400, "inside the picture"),
    ({"x": 1.2}, 422, ""),
    ({"w": 0}, 422, ""),
])
async def test_invalid_boxes_are_refused(preset_with_landmarks, box, status, words):
    client, _, detail = preset_with_landmarks
    target = detail["landmark_list"][0]
    response = await client.patch(f"/api/landmarks/{target['id']}", json=box)
    assert response.status_code == status, response.text
    assert words in response.text
    unchanged = (await client.get(f"/api/presets/{detail['id']}")).json()
    assert landmark(unchanged, target["id"])["x"] == pytest.approx(target["x"])


async def test_unknown_landmark_is_404(preset_with_landmarks):
    client, _, _ = preset_with_landmarks
    assert (await client.patch("/api/landmarks/nope", json={"x": 0.1})).status_code == 404
