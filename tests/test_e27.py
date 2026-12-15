"""Gwell (Yoosee) E27 bulb driver: burst timing, the known tilt slack and the longer settle wait.

The protocol and proxy are the A28b's (tests/test_gwell.py covers them in depth); these tests check what the
E27 changes and that the shared parts still apply to it.
"""

import asyncio
import time

import httpx
import numpy as np
import pytest

from app.camera import registry
from app.camera.base import Capabilities
from app.camera.drivers import DRIVERS
from app.camera.drivers.base import ConnectionSettings
from app.camera.drivers.gwell_yoosee_a28b.client import GwellCameraClient
from app.camera.drivers.gwell_yoosee_a28b.proxy import GwellProxyHooks
from app.camera.drivers.gwell_yoosee_a28b.soap import envelope, operation_name, parse_continuous_move
from app.camera.drivers.gwell_yoosee_e27 import client as e27
from app.camera.drivers.gwell_yoosee_e27.client import GwellE27CameraClient
from app.camera.onvif.soap import SOAP12, TPTZ
from app.camera.simulator import SimulatorCameraClient
from app.control import motion, settle
from app.control.aligner import AlignTarget, RefData, align
from app.control.calibration import FIRST_PROBE, calibrate
from app.control.jobs import Job, JobManager
from app.core.credentials import CredentialService
from app.database import SessionLocal
from app.main import app
from app.models import Camera
from app.proxy.passthrough import ProxyManager, create_proxy_app
from app.vision import landmarks as lm
from app.vision.imaging import structure
from app.vision.lighting import describe
from app.vision.matcher import LandmarkBox

DROPS_CONNECTION = {"Stop", "RelativeMove", "AbsoluteMove", "GetStatus", "GetNodes", "GetPresets"}


class FakeBulb:
    """Answers like the bulb's ONVIF server and records (sent, answered, operation, body) for every request."""

    def __init__(self, delay: float = 0.0):
        self.delay = delay
        self.calls: list[tuple[float, float, str, bytes]] = []

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        started = time.monotonic()
        operation = operation_name(request.content)
        if self.delay:
            await asyncio.sleep(self.delay)
        self.calls.append((started, time.monotonic(), operation, request.content))
        if operation in DROPS_CONNECTION:
            raise httpx.RemoteProtocolError("Server disconnected without sending a response.")
        return httpx.Response(200, content=envelope(f"<tptz:{operation}Response/>"),
                              headers={"content-type": "application/soap+xml"})

    def sends(self) -> list[float]:
        return [c[0] for c in self.calls if c[2] == "ContinuousMove"]

    def moves(self) -> list[tuple[str, str]]:
        return [parse_continuous_move(c[3])[1:] for c in self.calls if c[2] == "ContinuousMove"]


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    """Scaled-down timing: a burst of 0.1 s (one unit = 1 s), a 0.02 s margin, held calls every 0.02 s."""
    monkeypatch.setattr(e27, "BURST_SECONDS", 0.1)
    monkeypatch.setattr(e27, "CALL_MARGIN", 0.02)
    monkeypatch.setattr(e27, "SECONDS_PER_UNIT", 1.0)
    monkeypatch.setattr(e27, "REPEAT_INTERVAL", 0.02)
    monkeypatch.setattr(e27, "MAX_HOLD", 2.0)
    monkeypatch.setattr(motion, "COMPOSITE_PAUSE", 0.0)
    monkeypatch.setattr(settle, "POLL_INTERVAL", 0.0)


def make_client(camera: FakeBulb) -> GwellE27CameraClient:
    return GwellE27CameraClient("192.0.2.40", 5000, "admin", "PASSWORD", "rtsp://x/onvif2", persistent_stream=False,
                                profile_token="IPCProfilesToken0", transport=httpx.MockTransport(camera))


# -- driver -----------------------------------------------------------------------------------------------
def test_driver_registry_and_metadata(monkeypatch):
    monkeypatch.undo()  # the real timing, not the scaled-down one
    driver = DRIVERS["gwell_yoosee_e27"]
    info, caps = driver.info, driver.capabilities
    assert len(info.id) <= 20
    assert (info.vendor, info.model, info.default_onvif_port) == ("Gwell (Yoosee)", "E27 bulb", 5000)
    assert "E27" in info.label and "no presets" in info.label
    assert caps.presets == "virtual" and not caps.relative_move_native and not caps.stop_supported
    assert caps.move_quantum == pytest.approx(0.02) == pytest.approx(FIRST_PROBE)  # one burst = one first probe
    assert caps.min_backlash == pytest.approx((0.0, 0.02))  # tilt loses one burst on a reversal
    assert caps.settle_min_seconds == 5.0
    assert isinstance(driver.proxy, GwellProxyHooks)
    client = driver.create_client("", ConnectionSettings("192.0.2.40", 5000, "admin", "PASSWORD", "rtsp://x/onvif2"),
                                  persistent_stream=False)
    assert type(client) is GwellE27CameraClient
    assert client.move_quantum == client.min_command == pytest.approx(0.02)
    assert not client.timing().extends and client.timing().burst_seconds == 1.0
    assert client.timing().call_margin == 0.2


def test_other_drivers_keep_no_slack_floor_and_the_default_settle_wait():
    for driver_id in ("tplink_tapo", "gwell_yoosee_a28b", "xiongmai_icsee_a28b", "simulation"):
        caps = DRIVERS[driver_id].capabilities
        assert caps.min_backlash == (0.0, 0.0) and caps.settle_min_seconds is None, driver_id
    a28b = GwellCameraClient("h", 5000, "u", "p", "").timing()
    assert a28b.extends and a28b.call_margin == 0.0  # the A28b's calls still extend the burst, with no margin


# -- burst timing ------------------------------------------------------------------------------------------
async def test_emulated_move_spaces_its_calls_by_a_whole_burst():
    camera = FakeBulb(delay=0.01)
    client = make_client(camera)
    moved = await client.relative_move(0.3, -0.2)
    sends = camera.sends()
    assert camera.moves() == [("1.00", "0.00")] * 3 + [("0.00", "-1.00")] * 2  # one call per burst
    # never merged into one burst: each call waits for the previous answer, one burst and the margin
    assert all(b - a >= 0.1 + 0.02 for a, b in zip(sends, sends[1:], strict=False))
    assert moved == pytest.approx((0.3, -0.2), abs=0.01)
    assert client.pose == pytest.approx(list(moved))
    assert not client.moving


async def test_emulated_move_waits_for_a_burst_left_running_by_a_hold():
    camera = FakeBulb()
    client = make_client(camera)
    await client.continuous_move(-1.0, 0.0)
    await asyncio.sleep(0.03)
    moved = await client.relative_move(0.1, 0.0)  # interrupts the hold while its burst still runs
    first = camera.sends()[[m[0] for m in camera.moves()].index("1.00")]
    assert first >= camera.calls[0][1] + 0.1 + 0.02 - 0.005  # not before the hold's burst and the margin ended
    assert moved == pytest.approx((0.1, 0.0), abs=0.01)


async def test_a_held_move_keeps_the_short_repeat_and_counts_only_whole_bursts():
    camera = FakeBulb()
    client = make_client(camera)
    started = time.monotonic()
    await client.continuous_move(1.0, 0.0)
    await asyncio.sleep(0.35)
    await client.stop()
    elapsed = time.monotonic() - started
    sends = camera.sends()
    assert len(sends) >= 10  # one call every 0.02 s, as on the A28b
    assert min(b - a for a, b in zip(sends, sends[1:], strict=False)) < 0.05
    # Calls inside a running burst add nothing: the pose counts bursts, not calls.
    bursts = round(client.pose[0] / 0.1)
    assert client.pose[0] == pytest.approx(bursts * 0.1)
    assert 1 <= bursts <= elapsed / 0.1 + 1


# -- proxy hooks, shared with the A28b ---------------------------------------------------------------------
def frigate(operation: str, inner: str = "") -> bytes:
    return (f'<soap-env:Envelope xmlns:soap-env="{SOAP12}"><soap-env:Body><ns0:{operation} xmlns:ns0="{TPTZ}">'
            f"{inner}</ns0:{operation}></soap-env:Body></soap-env:Envelope>").encode()


@pytest.fixture
async def proxy():
    credentials = CredentialService()
    db = SessionLocal()
    camera = Camera(name="bulb", adapter_type="gwell_yoosee_e27", onvif_host="192.0.2.40", onvif_port=5000,
                    onvif_username="admin", onvif_password_enc=credentials.encrypt("PASSWORD"),
                    snapshot_url_enc=credentials.encrypt("http://192.0.2.20:1984/api/frame.jpeg?src=bulb"),
                    profile_token="IPCProfilesToken0", proxy_port=2210)
    db.add(camera)
    db.commit()
    db.refresh(camera)
    db.close()
    fake, upstream = FakeBulb(), FakeBulb()
    client = registry.get_client(camera, credentials)
    client._transport = httpx.MockTransport(fake)
    manager = ProxyManager(None, JobManager(), credentials)
    manager.http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    transport = httpx.ASGITransport(app=create_proxy_app(camera.id, manager))
    async with httpx.AsyncClient(transport=transport, base_url="http://proxy.local:2210") as http:
        yield http, fake, upstream, client
    await client.stop()
    await manager.http.aclose()
    registry.forget_client(camera.id)


async def test_proxy_answers_what_the_camera_cannot(proxy):
    http, fake, upstream, client = proxy
    assert type(client) is GwellE27CameraClient
    for operation in ("GetNodes", "GetStatus", "GetPresets", "Stop"):
        assert (await http.post("/onvif/ptz_service", content=frigate(operation))).status_code == 200, operation
    refused = await http.post("/onvif/ptz_service", content=frigate("RelativeMove"))
    assert refused.status_code == 500 and b"ActionNotSupported" in refused.content
    assert fake.calls == [] and upstream.calls == []


async def test_proxy_runs_frigate_holds_through_the_client(proxy):
    http, fake, upstream, client = proxy
    velocity = '<ns0:Velocity><ns1:PanTilt xmlns:ns1="http://www.onvif.org/ver10/schema" x="0" y="0.5"/></ns0:Velocity>'
    assert (await http.post("/onvif/ptz_service", content=frigate("ContinuousMove", velocity))).status_code == 200
    await asyncio.sleep(0.1)
    await http.post("/onvif/ptz_service", content=frigate("Stop"))
    assert len(fake.moves()) >= 3 and set(fake.moves()) == {("0.00", "0.50")}
    assert {c[2] for c in fake.calls} == {"ContinuousMove"} and upstream.calls == []


# -- known tilt slack: calibration floor and alignment ------------------------------------------------------
QUANTUM = 0.02


class BurstSimulator(SimulatorCameraClient):
    """The simulator, moving in whole bursts of QUANTUM like the bulb."""

    def __init__(self, camera_id: str) -> None:
        super().__init__(camera_id)
        self.move_quantum = self.min_command = QUANTUM
        self.last_move = (0.0, 0.0)

    async def relative_move(self, pan: float, tilt: float) -> None:
        made = [float(np.sign(v) * QUANTUM * max(round(abs(v) / QUANTUM), 1)) if abs(v) >= QUANTUM / 2 else 0.0
                for v in (pan, tilt)]
        self.last_move = (made[0], made[1])
        await super().relative_move(*made)


def bulb_simulator(camera_id: str, tilt_backlash: float) -> BurstSimulator:
    SimulatorCameraClient.reset(camera_id, seed=3, inverted=False, px_per_unit=3800.0, tilt_px_per_unit=3400.0,
                                move_noise=0.0, backlash=0.0, tilt_backlash=tilt_backlash, preset_error=0.0)
    return BurstSimulator(camera_id)


async def test_calibration_without_a_floor_is_unchanged():
    client = bulb_simulator("nofloor", tilt_backlash=0.0)
    calibration = await calibrate(client, 0.0, 2.0, Job(camera_id="nofloor", kind="calibrate"))
    assert calibration.backlash == pytest.approx([0.0, 0.0], abs=1e-3)
    assert calibration.backlash_floor == [0.0, 0.0]


async def test_calibration_applies_the_slack_floor_and_alignment_adds_it_on_a_reversal():
    # Calibration sees no tilt slack (as when the bulb swings), but the driver knows it loses one burst.
    client = bulb_simulator("floor", tilt_backlash=0.0)
    job = Job(camera_id="floor", kind="calibrate")
    calibration = await calibrate(client, 0.0, 2.0, job, min_backlash=(0.0, QUANTUM))
    assert calibration.backlash[0] == pytest.approx(0.0, abs=1e-3)
    assert calibration.backlash[1] == pytest.approx(QUANTUM)
    assert calibration.summary()["backlash_floor_px"] == [0.0, pytest.approx(68.0, abs=1.0)]
    assert any("known to have at least 0.0200" in entry["text"] for entry in job.log)

    # The real camera has that slack. Save the view, then put the camera one burst too high, its gears engaged
    # for downward moves.
    state = client.state
    state.pose = [0.0, 0.0]
    image, second = client.render(), client.render()
    picks = lm.suggest(structure(image), 3, s_stable=structure(second))
    boxes = [LandmarkBox(str(i), c.x, c.y, c.w, c.h) for i, c in enumerate(picks)]
    ref = RefData("master", "Daylight", image, structure(image), np.zeros(2), describe(image), True)
    state.tilt_backlash, state.pose, state.play = QUANTUM, [0.0, QUANTUM], [0.0, 0.0]
    target = AlignTarget(camera_id="floor", preset_id="p1", preset_token="1", preset_name="Front", refs=[ref],
                         landmarks=boxes, ignore_cells=[0, 1, 2, 3], calibration=calibration, tolerance_px=4.0,
                         settle_min=0.0, settle_timeout=2.0)
    outcome = await align(client, target, Job(camera_id="floor", kind="align"), skip_goto=True)
    assert outcome.status == "aligned", (outcome.message, outcome.steps)
    tilts = [step["move"][1] for step in outcome.steps]
    # The first step does not know the gear position and overshoots; the reversal after it adds one whole
    # burst of slack to the one burst it needs.
    assert len(tilts) == 2 and tilts[0] < 0 < tilts[1]
    assert tilts[1] == pytest.approx(2 * QUANTUM)
    assert abs(state.pose[1]) < 1e-6


# -- settle default ------------------------------------------------------------------------------------------
async def test_a_new_camera_gets_the_driver_settle_wait_unless_one_is_given(monkeypatch):
    async def discover(self):
        return "IPCProfilesToken0", Capabilities(relative_move=True, continuous_move=True), []

    monkeypatch.setattr(GwellCameraClient, "discover", discover)  # nothing may reach the network
    base = {"onvif_host": "192.0.2.40", "onvif_username": "admin", "onvif_password": "PASSWORD",
            "snapshot_url": "http://192.0.2.20:1984/api/frame.jpeg?src=bulb"}
    cases = [("gwell_yoosee_e27", None, 5.0), ("gwell_yoosee_e27", 1.5, 1.5), ("gwell_yoosee_a28b", None, 0.8)]
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as http:
        await http.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        for index, (driver_id, given, expected) in enumerate(cases):
            payload = {**base, "name": f"cam{index}", "adapter_type": driver_id, "proxy_port": 2220 + index}
            if given is not None:
                payload["settle_min_seconds"] = given
            created = await http.post("/api/cameras", json=payload)
            assert created.status_code == 201, created.text
            camera = created.json()["camera"]
            try:
                assert camera["settings"]["settle_min_seconds"] == expected, driver_id
                assert camera["onvif_port"] == 5000
            finally:
                assert (await http.delete(f"/api/cameras/{camera['id']}")).status_code == 204
