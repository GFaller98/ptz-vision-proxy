import asyncio

import httpx
import pytest

from app.camera.simulator import SimulatorCameraClient
from app.control import settle
from app.main import app
from app.runtime import jobs, proxies


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(settle, "POLL_INTERVAL", 0.0)
    monkeypatch.setattr("app.control.references.STABILITY_DELAY", 0.0)


async def wait_job(client: httpx.AsyncClient, camera_id: str, timeout: float = 120) -> dict:
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while loop.time() < end:
        job = (await client.get(f"/api/cameras/{camera_id}/job")).json()
        if job and job["state"] != "running":
            return job
        await asyncio.sleep(0.05)
    raise AssertionError("job did not finish")


async def test_full_setup_flow_on_a_simulated_upside_down_camera():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        assert (await client.get("/api/cameras")).status_code == 401
        login = await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        assert login.status_code == 303

        created = await client.post("/api/cameras", json={"name": "Front", "adapter_type": "simulation", "proxy_port": 2151})
        assert created.status_code == 201, created.text
        camera = created.json()["camera"]
        camera_id = camera["id"]
        try:
            assert [p["name"] for p in camera["presets"]] == ["Front", "Side", "Garage"]
            SimulatorCameraClient.reset(camera_id, inverted=True, seed=4)
            await client.patch(f"/api/cameras/{camera_id}", json={"settle_min_seconds": 0, "tolerance_px": 4})
            preset_id = camera["presets"][0]["id"]

            # 1. calibrate at the preset
            response = await client.post(f"/api/cameras/{camera_id}/calibrate", json={"preset_id": preset_id})
            assert response.status_code == 200
            job = await wait_job(client, camera_id)
            assert job["state"] == "done", job
            calibration = (await client.get(f"/api/cameras/{camera_id}")).json()["calibration"]
            assert calibration["mounting"] == "upside-down"

            # 2. go to the preset, nudge it to the exact spot, and save the view (one click: capture + save)
            sim = SimulatorCameraClient.state_for(camera_id)
            await client.post(f"/api/presets/{preset_id}/goto")
            sim.pose = [0.0, 0.0]  # the "exact spot" a user would save
            capture = (await client.post(f"/api/presets/{preset_id}/capture")).json()
            assert capture["first"] is True
            detail = (await client.post(f"/api/presets/{preset_id}/references", json={"capture_id": capture["capture_id"]})).json()
            assert detail["setup"] == "ready"
            assert len(detail["landmark_list"]) == 3  # suggested automatically
            assert all(m["badge"] == "green" for m in detail["landmark_list"])

            # 3. click-to-map an extra landmark
            clicked = (await client.post(f"/api/presets/{preset_id}/landmarks", json={"x": 0.5, "y": 0.75})).json()
            assert clicked["landmark"]["badge"] in {"green", "yellow", "red"}
            assert clicked["landmark"]["reason"]

            # 4. align from an imprecise preset recall
            response = await client.post(f"/api/presets/{preset_id}/align")
            assert response.status_code == 200
            job = await wait_job(client, camera_id)
            assert job["result"]["status"] in {"aligned", "improved"}, job
            assert abs(sim.pose[0]) * 1400 < 6 and abs(sim.pose[1]) * 1400 < 6

            # 5. check without moving
            check = (await client.post(f"/api/presets/{preset_id}/check")).json()
            assert check["ok"] and abs(check["dx"]) < 6
            assert (await client.get(check["capture_url"])).headers["content-type"] == "image/jpeg"

            # 6. night lighting: capture estimates the offset against the day reference
            sim.lighting = "night_ir"
            capture = (await client.post(f"/api/presets/{preset_id}/capture")).json()
            assert capture["first"] is False and capture["estimate"]["ok"] is True
            detail = (await client.post(f"/api/presets/{preset_id}/references", json={
                "capture_id": capture["capture_id"], "offset_x": capture["estimate"]["dx"], "offset_y": capture["estimate"]["dy"],
            })).json()
            assert sorted(r["label"] for r in detail["reference_list"]) == ["Daylight", "Night (infrared)"]

            events = (await client.get(f"/api/events?camera_id={camera_id}")).json()
            assert any(e["kind"] == "calibrated" for e in events)
            assert any(e["kind"].startswith("align_") for e in events)

            # 7. activity pages back without gaps or repeats
            first = (await client.get(f"/api/events?camera_id={camera_id}&limit=1")).json()
            second = (await client.get(f"/api/events?camera_id={camera_id}&limit=1&before={first[0]['id']}")).json()
            paged = first + second
            rest = (await client.get(f"/api/events?camera_id={camera_id}&limit=300&before={second[-1]['id']}")).json()
            assert [e["id"] for e in paged + rest] == [e["id"] for e in events]

            # 8. home-page alignment: measures against the last-called preset without moving
            sim.lighting = "day"
            status = (await client.get(f"/api/cameras/{camera_id}/alignment")).json()
            assert status["state"] == "measured", status
            assert status["preset_id"] == preset_id and status["last_called"] is True
            assert status["distance"] < 6 and status["within_tolerance"] is True
            sim.pose = [sim.pose[0] + 20 / 1400, sim.pose[1]]
            status = (await client.get(f"/api/cameras/{camera_id}/alignment")).json()
            assert status["state"] == "measured" and status["distance"] > 10, status

            # 9. "Correct now" from the home page: align from where the camera is, without a preset recall
            moves_before = len(sim.moves)
            response = await client.post(f"/api/presets/{preset_id}/align", json={"skip_goto": True})
            assert response.status_code == 200
            job = await wait_job(client, camera_id)
            assert job["result"]["status"] in {"aligned", "improved"}, job
            assert not any(m[0] == "preset" for m in sim.moves[moves_before:])
            assert abs(sim.pose[0]) * 1400 < 6

            config = (await client.get(f"/api/cameras/{camera_id}/frigate-config")).json()["yaml"]
            assert "port: 2151" in config
        finally:
            await jobs.cancel(camera_id, "test end", wait=True)
            await proxies.stop_camera(camera_id)


async def test_validation_messages_are_readable():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        response = await client.post("/api/cameras", json={"name": "Tapo", "proxy_port": 2152, "onvif_host": "10.0.0.9"})
        assert response.status_code == 422
        assert "Please fill in" in response.text


async def test_health_reports_the_package_version():
    import tomllib
    from pathlib import Path

    from app import __version__

    pyproject = tomllib.loads((Path(__file__).parents[1] / "pyproject.toml").read_text(encoding="utf-8"))
    assert pyproject["project"]["version"] == __version__
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        health = (await client.get("/api/health")).json()
        assert health["status"] == "ok" and health["app_version"] == __version__


async def test_simulator_state_can_be_read_back():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        created = await client.post("/api/cameras", json={"name": "Sim state", "adapter_type": "simulation", "proxy_port": 2153})
        assert created.status_code == 201, created.text
        camera_id = created.json()["camera"]["id"]
        try:
            SimulatorCameraClient.reset(camera_id, inverted=True, seed=1)
            state = (await client.get(f"/api/cameras/{camera_id}/simulate")).json()
            assert state == {"lighting": "day", "inverted": True}
            await client.post(f"/api/cameras/{camera_id}/simulate", json={"inverted": False, "lighting": "night_ir"})
            state = (await client.get(f"/api/cameras/{camera_id}/simulate")).json()
            assert state == {"lighting": "night_ir", "inverted": False}
        finally:
            await proxies.stop_camera(camera_id)
            await client.delete(f"/api/cameras/{camera_id}")
