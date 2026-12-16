"""Calibration measures how long a move takes to show in the pictures and uses it afterwards."""

import asyncio

import numpy as np
import pytest

from app.camera import registry
from app.camera.simulator import SimulatorCameraClient
from app.control import calibration as calibration_module
from app.control import motion, settle
from app.control.calibration import Calibration, CalibrationError, calibrate
from app.control.jobs import Job
from app.control.settle import _small, camera_shift, wait_until_still
from app.core.credentials import CredentialService
from app.models import Camera

PX_PER_UNIT = 1400.0


@pytest.fixture(autouse=True)
def fast_settle(monkeypatch):
    monkeypatch.setattr(settle, "POLL_INTERVAL", 0.0)
    monkeypatch.setattr(motion, "COMPOSITE_PAUSE", 0.0)


def make_sim(camera_id: str, **overrides) -> SimulatorCameraClient:
    SimulatorCameraClient.reset(camera_id, seed=7, **overrides)
    return SimulatorCameraClient(camera_id)


def shift(a: np.ndarray, b: np.ndarray) -> float:
    return camera_shift(_small(a), _small(b))


async def test_the_simulator_can_delay_moves_in_its_pictures():
    client = make_sim("delay", picture_delay=0.3, move_noise=0.0, backlash=0.0)
    before = await client.snapshot()
    await client.relative_move(0.04, 0.0)
    assert shift(before, await client.snapshot()) < settle.MOVING_SHIFT_PX
    await asyncio.sleep(0.35)
    assert shift(before, await client.snapshot()) > 5


async def test_a_latency_shorter_than_the_picture_delay_takes_a_frame_from_before_the_move():
    client = make_sim("early", picture_delay=1.0, move_noise=0.0, backlash=0.0)
    before = await client.snapshot()
    await client.relative_move(0.04, 0.0)
    frame = await wait_until_still(client, 0.0, 3.0)  # the simulator's own latency is 0
    assert shift(before, frame) < settle.MOVING_SHIFT_PX  # the move had not shown yet

    client.motion_latency = 1.3
    before = await client.snapshot()
    await client.relative_move(0.04, 0.0)
    frame = await wait_until_still(client, 0.0, 3.0)
    assert shift(before, frame) > 5


async def test_calibration_measures_the_picture_delay_and_uses_it():
    client = make_sim("slow", inverted=True, picture_delay=0.3)
    job = Job(camera_id="slow", kind="calibrate")
    cal = await calibrate(client, 0.0, 3.0, job)
    assert 0.3 <= cal.motion_latency <= 0.8
    assert client.motion_latency == cal.motion_latency
    assert cal.summary()["motion_latency_s"] == round(cal.motion_latency, 2)
    assert cal.J[0, 0] == pytest.approx(PX_PER_UNIT, rel=0.15)
    assert cal.J[1, 1] == pytest.approx(-PX_PER_UNIT, rel=0.15)
    assert any("shows in the pictures" in entry["text"] for entry in job.log)


async def test_a_move_that_never_shows_keeps_the_current_latency(monkeypatch):
    monkeypatch.setattr(calibration_module, "LATENCY_TIMEOUT", 0.3)
    client = make_sim("frozen", picture_delay=60.0)
    client.motion_latency = 0.5
    job = Job(camera_id="frozen", kind="calibrate")
    latency, frame, _ = await calibration_module._measure_latency(client, 0.0, 0.5, job)
    assert latency is None and frame is not None
    assert client.motion_latency == 0.5
    assert any(e["level"] == "warning" and "not measured" in e["text"] for e in job.log)


async def test_a_failed_calibration_puts_the_previous_latency_back(monkeypatch):
    async def fail(*args, **kwargs):
        raise CalibrationError("no")

    monkeypatch.setattr(calibration_module, "_calibrate_axes", fail)
    client = make_sim("failed", picture_delay=0.2)
    client.motion_latency = 0.4
    with pytest.raises(CalibrationError):
        await calibrate(client, 0.0, 2.0, Job(camera_id="failed", kind="calibrate"))
    assert client.motion_latency == 0.4


def stored(**extra) -> dict:
    data = {"jacobian": [[1400.0, 0.0], [0.0, -1400.0]], "backlash": [0.004, 0.004], "min_step": [0.002, 0.002],
            "repeatability_px": [1.0, 1.0], "expected_precision_px": 2.0, "overlay_cells": [0], "probe": [0.02, 0.02],
            "frame_width": 1280, "frame_height": 720, "calibrated_at": "2026-01-01T00:00:00+00:00"}
    return {**data, **extra}


def test_stored_calibrations_without_a_latency_still_load():
    cal = Calibration.from_dict(stored())
    assert cal.motion_latency is None
    assert cal.summary()["motion_latency_s"] is None
    assert Calibration.from_dict(cal.to_dict()) == cal


def test_the_latency_survives_a_round_trip():
    cal = Calibration.from_dict(stored(motion_latency=5.31, some_future_field=1))
    assert cal.motion_latency == 5.31
    data = cal.to_dict()
    assert data["motion_latency"] == 5.31 and data["summary"]["motion_latency_s"] == 5.31
    assert Calibration.from_dict(data) == cal


def test_the_registry_applies_a_stored_latency():
    credentials = CredentialService()
    camera = Camera(id="cam-latency", name="restreamed", adapter_type="tplink_tapo", onvif_host="10.0.0.5",
                    onvif_port=2020, onvif_username="u", onvif_password_enc=credentials.encrypt("p"),
                    stream_url_enc=credentials.encrypt("rtsp://x/stream1"), snapshot_url_enc=credentials.encrypt(""),
                    profile_token="profile_1", calibration=stored(motion_latency=5.3))
    try:
        assert registry.get_client(camera, credentials).motion_latency == 5.3
        camera.onvif_port = 2021  # changed settings build a new client, which gets the stored value again
        assert registry.get_client(camera, credentials).motion_latency == 5.3
    finally:
        registry.forget_client(camera.id)
    plain = Camera(id="cam-plain", name="direct", adapter_type="simulation", calibration=stored())
    try:
        assert registry.get_client(plain, credentials).motion_latency == 0.0
    finally:
        registry.forget_client(plain.id)
