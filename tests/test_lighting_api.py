"""Lighting states over the API: slots, manual overrides, main view changes, caps and statistics."""

import httpx
import pytest

from app.api import routes
from app.camera.simulator import SimulatorCameraClient
from app.control import settle
from app.core.events import record_event
from app.main import app
from app.runtime import jobs, proxies


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(settle, "POLL_INTERVAL", 0.0)
    monkeypatch.setattr("app.control.references.STABILITY_DELAY", 0.0)
    routes._captures.clear()


@pytest.fixture
async def studio():
    """A signed-in client, a simulated camera and its first preset."""
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        created = await client.post("/api/cameras", json={"name": "Yard", "adapter_type": "simulation", "proxy_port": 2181})
        assert created.status_code == 201, created.text
        camera = created.json()["camera"]
        SimulatorCameraClient.reset(camera["id"], seed=4)
        sim = SimulatorCameraClient.state_for(camera["id"])
        sim.pose = [0.0, 0.0]
        try:
            yield client, camera["id"], camera["presets"][0]["id"], sim
        finally:
            await jobs.cancel(camera["id"], "test end", wait=True)
            await proxies.stop_camera(camera["id"])


async def save(client, preset_id, sim, lighting, **body):
    sim.lighting = lighting
    capture = (await client.post(f"/api/presets/{preset_id}/capture")).json()
    response = await client.post(f"/api/presets/{preset_id}/references",
                                 json={"capture_id": capture["capture_id"], **body})
    return capture, response


def slot(detail, state):
    return next(s for s in detail["lighting_slots"] if s["state"] == state)


def reference(detail, reference_id):
    return next(r for r in detail["reference_list"] if r["id"] == reference_id)


async def test_snapshot_headers_carry_the_lighting(studio):
    client, camera_id, _, sim = studio
    for mode in ("day", "night_color", "night_ir"):
        sim.lighting = mode
        response = await client.get(f"/api/cameras/{camera_id}/snapshot?w=320")
        assert response.status_code == 200
        assert response.headers["X-Lighting-State"] == mode
        assert float(response.headers["X-Lighting-Brightness"]) > 0
        assert response.headers["X-Lighting-Borderline"] in {"true", "false"}


async def test_slots_group_views_by_state_and_capture_reports_the_slot(studio):
    client, camera_id, preset_id, sim = studio
    capture, response = await save(client, preset_id, sim, "day")
    assert capture["first"] is True and capture["lighting"]["state"] == "day"
    assert capture["slot"] == {"state": "day", "active": 0, "suggested": 0}
    detail = response.json()
    master = detail["reference_list"][0]
    assert master["state"] == "day" and master["state_source"] == "detected" and master["is_master"]
    assert slot(detail, "day")["active_ids"] == [master["id"]] and slot(detail, "day")["has_master"]
    assert slot(detail, "day")["landmarks_total"] == 3 and slot(detail, "day")["landmarks_ok"] == 3
    assert slot(detail, "night_ir")["active_ids"] == [] and slot(detail, "night_ir")["landmarks_ok"] == 0

    capture, response = await save(client, preset_id, sim, "night_ir")
    assert capture["first"] is False and capture["slot"]["state"] == "night_ir"
    assert capture["estimate"]["reference_id"] == master["id"]
    detail = response.json()
    assert [s["state"] for s in detail["lighting_slots"]] == ["day", "night_color", "night_ir"]
    assert len(slot(detail, "night_ir")["active_ids"]) == 1

    capture, response = await save(client, preset_id, sim, "day")
    assert capture["slot"] == {"state": "day", "active": 1, "suggested": 0}
    labels = sorted(r["label"] for r in response.json()["reference_list"])
    assert labels == ["Daylight", "Daylight 2", "Night (infrared)"]

    camera = (await client.get(f"/api/cameras/{camera_id}")).json()
    preset = next(p for p in camera["presets"] if p["id"] == preset_id)
    assert preset["lighting_states"] == ["day", "night_ir"]


async def test_save_with_a_state_override_and_move_it_later(studio):
    client, _, preset_id, sim = studio
    await save(client, preset_id, sim, "day")
    _, response = await save(client, preset_id, sim, "night_ir", state="night_color")
    detail = response.json()
    moved = next(r for r in detail["reference_list"] if not r["is_master"])
    assert moved["state"] == "night_color" and moved["state_source"] == "manual"
    assert moved["label"] == "Night (lamps)"
    assert moved["lighting"]["infrared"] is True  # the measured values stay

    patched = (await client.patch(f"/api/references/{moved['id']}", json={"state": "night_ir"})).json()
    assert reference(patched, moved["id"])["state"] == "night_ir"
    assert slot(patched, "night_ir")["active_ids"] == [moved["id"]]
    assert slot(patched, "night_color")["active_ids"] == []


async def test_make_main_rebases_offsets_and_landmarks(studio):
    client, _, preset_id, sim = studio
    _, response = await save(client, preset_id, sim, "day")
    first = response.json()
    master_id = first["reference_list"][0]["id"]
    width = first["frame"]["width"]
    _, response = await save(client, preset_id, sim, "night_ir", offset_x=20.0, offset_y=-10.0)
    detail = response.json()
    other = next(r for r in detail["reference_list"] if r["id"] != master_id)
    assert other["offset"] == [20.0, -10.0]
    before = {m["id"]: (m["x"], m["y"]) for m in detail["landmark_list"]}

    patched = (await client.patch(f"/api/references/{other['id']}", json={"is_master": True})).json()
    assert reference(patched, other["id"])["is_master"] is True
    assert reference(patched, other["id"])["offset"] == [0.0, 0.0]
    assert reference(patched, master_id)["offset"] == [-20.0, 10.0]
    for landmark in patched["landmark_list"]:
        x, _ = before[landmark["id"]]
        assert landmark["x"] == pytest.approx(x + 20.0 / width)
    assert slot(patched, "night_ir")["has_master"] and not slot(patched, "day")["has_master"]


async def test_deleting_the_main_view_prefers_a_daylight_view(studio):
    client, _, preset_id, sim = studio
    _, response = await save(client, preset_id, sim, "night_ir")
    master_id = response.json()["reference_list"][0]["id"]
    await save(client, preset_id, sim, "night_color")
    _, response = await save(client, preset_id, sim, "day")
    day_id = slot(response.json(), "day")["active_ids"][0]
    detail = (await client.delete(f"/api/references/{master_id}")).json()
    assert reference(detail, day_id)["is_master"] is True


async def test_saving_past_the_cap_is_a_409_and_keeps_the_capture(studio, monkeypatch):
    monkeypatch.setattr("app.control.references.MAX_SAMPLES_PER_STATE", 1)
    client, _, preset_id, sim = studio
    await save(client, preset_id, sim, "day")
    capture, response = await save(client, preset_id, sim, "day")
    assert response.status_code == 409
    assert "Daylight already has 1 view" in response.json()["detail"]
    # The picture is still there, so the user can store it in another state instead.
    retry = await client.post(f"/api/presets/{preset_id}/references",
                              json={"capture_id": capture["capture_id"], "state": "night_color"})
    assert retry.status_code == 200, retry.text


async def test_check_reports_lighting_and_the_view_that_matched(studio):
    client, _, preset_id, sim = studio
    _, response = await save(client, preset_id, sim, "day")
    day_id = response.json()["reference_list"][0]["id"]
    _, response = await save(client, preset_id, sim, "night_ir")
    ir_id = slot(response.json(), "night_ir")["active_ids"][0]
    sim.lighting = "night_ir"
    check = (await client.post(f"/api/presets/{preset_id}/check")).json()
    assert check["lighting"]["state"] == "night_ir"
    assert check["ok"] and check["reference_id"] == ir_id and check["reference_state"] == "night_ir"
    sim.lighting = "day"
    check = (await client.post(f"/api/presets/{preset_id}/check")).json()
    assert check["reference_id"] == day_id and check["reference_state"] == "day"


async def test_approving_a_suggested_view(studio):
    client, _, preset_id, sim = studio
    await save(client, preset_id, sim, "day")
    from app.control.references import save_reference
    from app.database import SessionLocal
    from app.models import Preset

    sim.lighting = "night_color"
    db = SessionLocal()
    try:
        preset = db.get(Preset, preset_id)
        frame = SimulatorCameraClient(preset.camera_id).render()
        suggested_id = save_reference(db, preset, frame, frame, (0.0, 0.0), status="suggested").id
    finally:
        db.close()
    detail = (await client.get(f"/api/presets/{preset_id}")).json()
    assert slot(detail, "night_color")["suggested_ids"] == [suggested_id]
    approved = (await client.patch(f"/api/references/{suggested_id}", json={"status": "active"})).json()
    assert slot(approved, "night_color")["active_ids"] == [suggested_id]
    assert slot(approved, "night_color")["suggested_ids"] == []


async def test_a_refused_approval_leaves_the_suggested_view_in_its_state(studio, monkeypatch):
    monkeypatch.setattr("app.control.references.MAX_SAMPLES_PER_STATE", 1)
    client, _, preset_id, sim = studio
    await save(client, preset_id, sim, "day")
    from app.control.references import save_reference
    from app.database import SessionLocal
    from app.models import Preset

    sim.lighting = "night_color"
    db = SessionLocal()
    try:
        preset = db.get(Preset, preset_id)
        frame = SimulatorCameraClient(preset.camera_id).render()
        suggested_id = save_reference(db, preset, frame, frame, (0.0, 0.0), status="suggested").id
    finally:
        db.close()
    # Daylight is full: approving into it is refused, and the view stays a night-with-lamps suggestion.
    response = await client.patch(f"/api/references/{suggested_id}", json={"status": "active", "state": "day"})
    assert response.status_code == 409
    detail = (await client.get(f"/api/presets/{preset_id}")).json()
    assert slot(detail, "night_color")["suggested_ids"] == [suggested_id]
    assert reference(detail, suggested_id)["state"] == "night_color"


async def test_slot_stats_split_own_and_borrowed_samples(studio):
    client, camera_id, preset_id, sim = studio
    await save(client, preset_id, sim, "day")
    runs = [("aligned", "night_ir", "night_ir", 0.9, [1.0, -2.0]), ("aligned", "night_ir", "day", 0.6, [3.0, 1.0]),
            ("no_reference", "night_ir", None, 0.0, [0.0, 0.0]), ("aligned", "day", "day", 0.95, [0.5, 0.5])]
    for status, lighting_state, reference_state, confidence, offset in runs:
        details = {"status": status, "confidence": confidence, "offset_px": offset, "lighting_state": lighting_state}
        if reference_state:
            details["reference_state"] = reference_state
        record_event(camera_id, f"align_{status}", "test", preset_id=preset_id, details=details)
    # Old events without a lighting state are ignored by the per-state numbers.
    record_event(camera_id, "align_aligned", "old", preset_id=preset_id, details={"status": "aligned"})
    detail = (await client.get(f"/api/presets/{preset_id}")).json()
    ir = slot(detail, "night_ir")["stats"]
    assert ir["runs"] == 3 and ir["aligned_rate"] == pytest.approx(2 / 3, abs=0.001)
    assert ir["own"]["runs"] == 1 and ir["borrowed"]["runs"] == 1
    assert ir["own_sample_rate"] == pytest.approx(1 / 3, abs=0.001)
    assert ir["median_error_px"] == pytest.approx(2.5)
    assert slot(detail, "day")["stats"]["runs"] == 1
    assert slot(detail, "night_color")["stats"] is None
