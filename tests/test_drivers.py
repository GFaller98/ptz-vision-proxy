import dataclasses
import logging
import xml.etree.ElementTree as ET
from types import SimpleNamespace

import httpx
import pytest
from fastapi import Response
from lxml.etree import QName
from onvif.exceptions import ONVIFError
from pydantic import ValidationError
from zeep.exceptions import Fault

import app.camera.drivers as drivers_module
from app.api.schemas import CameraConnection
from app.camera import registry
from app.camera.base import CameraCommandError, MoveTooSmall
from app.camera.drivers import ALIASES, DRIVERS, get_driver, resolve_driver_id
from app.camera.drivers.base import ConnectionSettings, ProxyContext, ProxyHooks
from app.camera.drivers.tplink_tapo import TapoDriver
from app.camera.drivers.tplink_tapo.client import TapoCameraClient
from app.camera.onvif.client import OnvifCameraClient
from app.camera.onvif.soap import SOAP12, SoapRequest, soap_fault
from app.config import get_settings
from app.control.jobs import JobManager
from app.core.credentials import CredentialService
from app.database import SessionLocal
from app.main import app
from app.models import Camera, Preset, Reference
from app.proxy import passthrough
from app.proxy.passthrough import ProxyManager, create_proxy_app

TER = "http://www.onvif.org/ver10/error"


def test_legacy_onvif_value_means_the_tapo_driver():
    assert ALIASES == {"onvif": "tplink_tapo"}
    assert resolve_driver_id("onvif") == "tplink_tapo"
    assert resolve_driver_id("tplink_tapo") == "tplink_tapo"
    assert resolve_driver_id("simulation") == "simulation"
    assert get_driver("onvif") is DRIVERS["tplink_tapo"]


def test_unknown_driver_falls_back_to_tapo_with_a_warning(caplog, monkeypatch):
    monkeypatch.setattr(drivers_module, "_warned", set())
    with caplog.at_level(logging.WARNING, logger="app.camera.drivers"):
        assert resolve_driver_id("no_such_camera") == "tplink_tapo"
    assert "no_such_camera" in caplog.text
    assert get_driver(None) is DRIVERS["tplink_tapo"]


@pytest.mark.parametrize("driver_id", sorted(DRIVERS))
def test_every_driver_describes_itself_consistently(driver_id):
    driver = DRIVERS[driver_id]
    info, caps = driver.info, driver.capabilities
    assert info.id == driver_id and len(info.id) <= 20  # Camera.adapter_type is String(20)
    client = driver.create_client("consistency", ConnectionSettings("10.0.0.5", 2020, "u", "p", "rtsp://x/stream1"),
                                  persistent_stream=False)
    assert client.motion_latency == caps.motion_latency
    assert info.vendor and info.model and info.label
    if info.needs_connection:
        assert info.default_onvif_port is not None and 1 <= info.default_onvif_port <= 65535
    assert caps.presets in {"native", "virtual"}
    assert caps.motion_latency >= 0 and caps.nudge_fallback > 0
    assert isinstance(driver.proxy, ProxyHooks)
    data = driver.as_dict()
    assert data["id"] == driver_id and set(data["capabilities"]) >= {
        "relative_move_native", "presets", "status_reliable", "stop_supported", "motion_latency", "nudge_fallback"}
    # The API accepts every driver id and alias as adapter_type; other values fail on that field.
    for value in (driver_id, *ALIASES):
        try:
            CameraConnection(adapter_type=value)
        except ValidationError as exc:  # missing host or credentials is fine here; a rejected driver is not
            assert all(error["loc"] != ("adapter_type",) for error in exc.errors()), exc
    with pytest.raises(ValidationError) as rejected:
        CameraConnection(adapter_type="not-a-driver")
    assert rejected.value.errors()[0]["loc"] == ("adapter_type",)


def test_tapo_driver_builds_a_tapo_client_with_tapo_values():
    driver = DRIVERS["tplink_tapo"]
    assert driver.info.default_onvif_port == 2020 and driver.capabilities.nudge_fallback == 0.01
    assert type(driver.proxy) is ProxyHooks  # the Tapo takes the proxy's default path everywhere
    client = driver.create_client("cam", ConnectionSettings("10.0.0.5", 2020, "u", "p", "rtsp://x/stream1"),
                                  persistent_stream=False)
    assert isinstance(client, TapoCameraClient)
    assert (client.host, client.port, client.username, client.password) == ("10.0.0.5", 2020, "u", "p")
    assert client.motion_latency == driver.capabilities.motion_latency == 2.5
    assert client.persistent_stream is False


async def test_default_proxy_hooks_change_nothing():
    hooks = ProxyHooks()
    request = SoapRequest("GetStatus", b"<x/>", {}, "onvif/ptz")
    ctx = ProxyContext(camera=None, proxy_base="http://proxy", client=lambda: None, forward=None, presets=list)
    assert await hooks.intercept(ctx, request) is None
    assert hooks.rewrite_request(ctx, request) is request
    assert hooks.rewrite_response(ctx, "GetStatus", b"<x/>") == b"<x/>"
    assert await hooks.continuous_move(ctx, request) is None
    assert await hooks.stop(ctx, request) is None
    assert await hooks.goto_preset(ctx, request) is None


def test_soap_fault_is_well_formed():
    root = ET.fromstring(soap_fault("Not supported", "ter:ActionNotSupported"))
    values = [e.text for e in root.iter(f"{{{SOAP12}}}Value")]
    assert values == ["env:Sender", "ter:ActionNotSupported"]
    assert root.find(f".//{{{SOAP12}}}Text").text == "Not supported"


async def test_drivers_endpoint_lists_public_drivers(monkeypatch):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        assert (await client.get("/api/drivers")).status_code == 401
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        drivers = (await client.get("/api/drivers")).json()
        assert [d["id"] for d in drivers] == ["tplink_tapo", "gwell_yoosee_a28b", "gwell_yoosee_e27", "xiongmai_icsee_a28b",
                                              "simulation"]
        tapo = drivers[0]
        assert tapo["vendor"] == "TP-Link" and tapo["default_onvif_port"] == 2020
        assert tapo["capabilities"]["motion_latency"] == 2.5
        monkeypatch.setattr(get_settings(), "enable_simulation", False)
        assert [d["id"] for d in (await client.get("/api/drivers")).json()] == [
            "tplink_tapo", "gwell_yoosee_a28b", "gwell_yoosee_e27", "xiongmai_icsee_a28b"]


# -- Tapo client: SOAP faults through _call, with a stubbed zeep PTZ service ------------------------
def onvif_fault(subcode: str, message: str = "") -> ONVIFError:
    """A zeep Fault wrapped the way onvif-zeep raises it."""
    try:
        try:
            raise Fault(message, code="Sender", subcodes=[QName(TER, subcode)])
        except Fault as fault:
            raise ONVIFError(fault)  # noqa: B904  (onvif-zeep chains implicitly, like this)
    except ONVIFError as error:
        return error


class StubPtz:
    def __init__(self, error: Exception):
        self.error = error
        self.calls = []

    def _fail(self, operation):
        def call(request):
            self.calls.append((operation, request))
            raise self.error
        return call

    def __getattr__(self, operation):
        return self._fail(operation)


def connected(client_class, error: Exception):
    client = client_class("10.0.0.5", 2020, "u", "p", "rtsp://x/stream1", persistent_stream=False)
    client._ptz = StubPtz(error)  # _connect() returns early: no network
    client._profile = SimpleNamespace(token="profile_1")
    return client


async def test_tapo_invalid_arg_on_relative_move_means_move_too_small():
    client = connected(TapoCameraClient, onvif_fault("InvalidArgVal"))
    with pytest.raises(MoveTooSmall, match="too small \\(InvalidArgVal\\)"):
        await client.relative_move(0.005, 0.0)
    operation, request = client._ptz.calls[0]
    assert operation == "RelativeMove"
    assert request == {"ProfileToken": "profile_1", "Translation": {"PanTilt": {"x": 0.005, "y": 0.0}}}
    assert client._ptz is not None  # a fault keeps the connection


@pytest.mark.parametrize("call,subcode,operation", [
    (lambda c: c.relative_move(0.2, 0.0), "ActionNotSupported", "RelativeMove"),
    (lambda c: c.continuous_move(0.5, 0.0), "InvalidArgVal", "ContinuousMove"),
    (lambda c: c.goto_preset("9"), "NoToken", "GotoPreset"),
])
async def test_other_tapo_faults_are_reported_as_command_errors(call, subcode, operation):
    client = connected(TapoCameraClient, onvif_fault(subcode, "no"))
    with pytest.raises(CameraCommandError) as raised:
        await call(client)
    assert not isinstance(raised.value, MoveTooSmall)
    assert str(raised.value) == f"The camera refused {operation} ({subcode}, no)"


async def test_generic_onvif_client_does_not_apply_the_tapo_mapping():
    client = connected(OnvifCameraClient, onvif_fault("InvalidArgVal"))
    with pytest.raises(CameraCommandError) as raised:
        await client.relative_move(0.005, 0.0)
    assert not isinstance(raised.value, MoveTooSmall)


async def test_a_network_error_drops_the_connection():
    client = connected(TapoCameraClient, OSError("connection reset"))
    with pytest.raises(OSError):
        await client.relative_move(0.2, 0.0)
    assert client._ptz is None and client._profile is None


# -- hook wiring in the proxy, with a made-up driver ---------------------------------------------------
class RecordingHooks(ProxyHooks):
    def __init__(self):
        self.seen = []

    async def intercept(self, ctx, request):
        self.seen.append(("intercept", request.operation))
        if request.operation == "GetStatus":
            return Response(b"<local/>", media_type="application/soap+xml")
        return None

    def rewrite_request(self, ctx, request):
        self.seen.append(("rewrite_request", request.operation))
        return dataclasses.replace(request, body=request.body.replace(b"<Security>token</Security>", b""))

    def rewrite_response(self, ctx, operation, content):
        self.seen.append(("rewrite_response", operation))
        return content + b"<!-- rewritten -->"

    async def goto_preset(self, ctx, request):
        self.seen.append(("goto_preset", request.preset_token))
        return Response(b"<moved-later/>", media_type="application/soap+xml"), False


class HookedDriver(TapoDriver):
    info = dataclasses.replace(TapoDriver.info, id="test_hooks")

    def __init__(self):
        self.proxy = RecordingHooks()


def soap(operation: str, inner: str = "") -> bytes:
    return (f'<s:Envelope xmlns:s="{SOAP12}"><s:Header><Security>token</Security></s:Header>'
            f'<s:Body><x:{operation} xmlns:x="http://www.onvif.org/ver20/ptz/wsdl">{inner}</x:{operation}></s:Body>'
            "</s:Envelope>").encode()


async def test_proxy_calls_driver_hooks(monkeypatch):
    driver = HookedDriver()
    monkeypatch.setitem(DRIVERS, "test_hooks", driver)
    credentials = CredentialService()
    db = SessionLocal()
    camera = Camera(name="hooked", adapter_type="test_hooks", onvif_host="10.0.0.5", onvif_port=2020,
                    onvif_username="u", onvif_password_enc=credentials.encrypt("p"), proxy_port=2100)
    db.add(camera)
    db.commit()
    preset = Preset(camera_id=camera.id, token="1", name="Front")
    db.add(preset)
    db.commit()
    db.add(Reference(preset_id=preset.id, image_path="/nonexistent.jpg", width=1280, height=720, label="Daylight",
                     is_master=True, status="active"))
    db.commit()
    camera_id, preset_id = camera.id, preset.id
    db.close()

    upstream_bodies = []

    def upstream(request: httpx.Request) -> httpx.Response:
        upstream_bodies.append(request.content)
        return httpx.Response(200, content=b"<a>http://10.0.0.5:2020/x</a>", headers={"content-type": "application/soap+xml"})

    started = []

    class Service:
        async def start_alignment(self, camera_id, preset_id, *, skip_goto=False, source="ui"):
            started.append((camera_id, preset_id, skip_goto))

    manager = ProxyManager(Service(), JobManager(), credentials)
    manager.http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    transport = httpx.ASGITransport(app=create_proxy_app(camera_id, manager))
    async with httpx.AsyncClient(transport=transport, base_url="http://proxy.local:2100") as client:
        local = await client.post("/onvif/ptz", content=soap("GetStatus"))
        forwarded = await client.post("/onvif/ptz", content=soap("GetCapabilities"))
        await client.post("/onvif/ptz", content=soap("GotoPreset", "<x:PresetToken>1</x:PresetToken>"))

    assert local.content == b"<local/>"
    assert len(upstream_bodies) == 1 and b"Security" not in upstream_bodies[0]
    assert forwarded.content == b"<a>http://proxy.local:2100/x</a><!-- rewritten -->"
    assert driver.proxy.seen == [
        ("intercept", "GetStatus"), ("intercept", "GetCapabilities"), ("rewrite_request", "GetCapabilities"),
        ("rewrite_response", "GetCapabilities"), ("goto_preset", "1"),
    ]
    assert started == [(camera_id, preset_id, False)]  # the hook did not move the camera, so alignment recalls the preset
    await manager.http.aclose()


# -- registry: stored adapter values pick the right client ---------------------------------------------
@pytest.mark.parametrize("adapter_type", ["onvif", "tplink_tapo", "no_such_camera"])
def test_registry_builds_a_tapo_client_for_stored_real_cameras(adapter_type):
    credentials = CredentialService()
    camera = Camera(id=f"cam-{adapter_type}", name=adapter_type, adapter_type=adapter_type, onvif_host="10.0.0.5",
                    onvif_port=2020, onvif_username="u", onvif_password_enc=credentials.encrypt("p"),
                    stream_url_enc=credentials.encrypt("rtsp://x/stream1"), snapshot_url_enc=credentials.encrypt(""),
                    profile_token="profile_1")
    try:
        client = registry.get_client(camera, credentials)
        assert type(client) is TapoCameraClient
        assert client.motion_latency == 2.5
        assert (client.host, client.port, client.username, client.password) == ("10.0.0.5", 2020, "u", "p")
        assert (client.stream_url, client.profile_token, client.persistent_stream) == ("rtsp://x/stream1", "profile_1", True)
        assert registry.get_client(camera, credentials) is client
    finally:
        registry.forget_client(camera.id)


# -- the remaining hooks: held moves, Stop, nudge size and a GotoPreset the driver did not carry out ----
class MovingHooks(ProxyHooks):
    def __init__(self):
        self.seen = []

    async def continuous_move(self, ctx, request):
        self.seen.append(("continuous_move", request.velocity))
        return Response(b"<moving/>", media_type="application/soap+xml")

    async def stop(self, ctx, request):
        self.seen.append(("stop", None))
        return Response(b"<stopped/>", media_type="application/soap+xml")

    async def goto_preset(self, ctx, request):
        self.seen.append(("goto_preset", request.preset_token))
        return Response(b"<moved-later/>", media_type="application/soap+xml"), False


class MovingDriver(TapoDriver):
    info = dataclasses.replace(TapoDriver.info, id="test_moving")
    capabilities = dataclasses.replace(TapoDriver.capabilities, nudge_fallback=0.05)

    def __init__(self):
        self.proxy = MovingHooks()


def moving_camera(**extra) -> str:
    credentials = CredentialService()
    db = SessionLocal()
    camera = Camera(name="moving", adapter_type="test_moving", onvif_host="10.0.0.5", onvif_port=2020,
                    onvif_username="u", onvif_password_enc=credentials.encrypt("p"), proxy_port=2101, **extra)
    db.add(camera)
    db.commit()
    db.add(Preset(camera_id=camera.id, token="1", name="Front"))  # no reference: no alignment for it
    db.commit()
    camera_id = camera.id
    db.close()
    return camera_id


class FakeClient:
    def __init__(self):
        self.recalled = []

    async def goto_preset(self, token):
        self.recalled.append(token)


def never_upstream(request: httpx.Request) -> httpx.Response:
    raise AssertionError(f"forwarded to the camera: {request.content!r}")


async def test_proxy_calls_move_and_stop_hooks_and_recalls_presets_the_hook_left(monkeypatch):
    driver = MovingDriver()
    monkeypatch.setitem(DRIVERS, "test_moving", driver)
    fake = FakeClient()
    monkeypatch.setattr(passthrough, "get_client", lambda camera, credentials: fake)
    camera_id = moving_camera(nudge_enabled=False)

    started = []

    class Service:
        async def start_alignment(self, *args, **kwargs):
            started.append(args)

    manager = ProxyManager(Service(), JobManager(), CredentialService())
    manager.http = httpx.AsyncClient(transport=httpx.MockTransport(never_upstream))
    transport = httpx.ASGITransport(app=create_proxy_app(camera_id, manager))
    async with httpx.AsyncClient(transport=transport, base_url="http://proxy.local:2101") as client:
        moving = await client.post("/onvif/ptz", content=soap("ContinuousMove", '<x:Velocity><PanTilt x="0.5" y="0"/></x:Velocity>'))
        stopped = await client.post("/onvif/ptz", content=soap("Stop"))
        await client.post("/onvif/ptz", content=soap("GotoPreset", "<x:PresetToken>1</x:PresetToken>"))
    await manager.http.aclose()

    assert (moving.content, stopped.content) == (b"<moving/>", b"<stopped/>")
    assert driver.proxy.seen == [("continuous_move", (0.5, 0.0)), ("stop", None), ("goto_preset", "1")]
    assert started == [] and fake.recalled == ["1"]  # no alignment set up, so the proxy recalled the preset itself


async def test_nudge_uses_the_driver_fallback_size_while_uncalibrated(monkeypatch):
    monkeypatch.setitem(DRIVERS, "test_moving", MovingDriver())
    moves = []

    async def fake_move_by(client, pan, tilt):
        moves.append((pan, tilt))

    monkeypatch.setattr(passthrough, "get_client", lambda camera, credentials: FakeClient())
    monkeypatch.setattr(passthrough, "move_by", fake_move_by)
    db = SessionLocal()
    camera = db.get(Camera, moving_camera())
    db.close()
    manager = ProxyManager(None, JobManager(), CredentialService())
    assert await manager.nudge(camera, (-0.6, 0.0)) == (-0.05, 0.0)
    assert moves == [(-0.05, 0.0)]
    await manager.http.aclose()
