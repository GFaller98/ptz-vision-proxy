"""XiongMai (iCSee) A28b driver: emulated RelativeMove, discovery, the proxy's refusals and rewrites, and the crop.

A stub stands in for the zeep PTZ service and a fake upstream for the camera behind the proxy. Nothing here talks
to the network.
"""

import asyncio
import time
import xml.etree.ElementTree as ET
from types import SimpleNamespace

import httpx
import numpy as np
import pytest
from lxml.etree import QName
from onvif.exceptions import ONVIFError
from zeep.exceptions import Fault

from app.camera import registry
from app.camera.base import CameraCommandError, Capabilities, MoveTooSmall
from app.camera.drivers import DRIVERS, get_driver
from app.camera.drivers.base import ConnectionSettings
from app.camera.drivers.xiongmai_icsee_a28b import XiongMaiDriver
from app.camera.drivers.xiongmai_icsee_a28b import client as xm
from app.camera.drivers.xiongmai_icsee_a28b.client import XiongMaiCameraClient
from app.camera.drivers.xiongmai_icsee_a28b.proxy import XiongMaiProxyHooks, hide_spaces
from app.camera.onvif.soap import SOAP12, TPTZ, TT, parse_soap
from app.camera.pictures import StreamPictures
from app.control.calibration import FIRST_PROBE
from app.control.jobs import JobManager
from app.core.credentials import CredentialService
from app.database import SessionLocal
from app.models import Camera
from app.proxy.passthrough import ProxyManager, create_proxy_app

TER = "http://www.onvif.org/ver10/error"
DRIVER_ID = "xiongmai_icsee_a28b"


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
    """Records (operation, request, monotonic time) for every call. RelativeMove fails the test."""

    def __init__(self, presets=(), errors=None):
        self.calls = []
        self.presets = list(presets)
        self.errors = errors or {}

    def _record(self, operation, request):
        self.calls.append((operation, request, time.monotonic()))
        if operation in self.errors:
            raise self.errors[operation]

    def RelativeMove(self, request):  # noqa: N802  (zeep names)
        raise AssertionError("RelativeMove must never reach this camera")

    def AbsoluteMove(self, request):  # noqa: N802
        raise AssertionError("AbsoluteMove must never reach this camera")

    def GetStatus(self, request):  # noqa: N802
        raise AssertionError("GetStatus is not trusted on this camera, so it is not asked")

    def GetPresets(self, request):  # noqa: N802
        self._record("GetPresets", request)
        return self.presets

    def ContinuousMove(self, request):  # noqa: N802
        self._record("ContinuousMove", request)

    def Stop(self, request):  # noqa: N802
        self._record("Stop", request)

    def GotoPreset(self, request):  # noqa: N802
        self._record("GotoPreset", request)

    def operations(self):
        return [c[0] for c in self.calls]


def connected(client: XiongMaiCameraClient, ptz: StubPtz, config=None) -> XiongMaiCameraClient:
    client._ptz = ptz  # _connect() returns early: no network
    client._profile = SimpleNamespace(token="000", PTZConfiguration=config)
    return client


def new_client(**kwargs) -> XiongMaiCameraClient:
    return XiongMaiCameraClient("192.0.2.10", 8899, "admin", "PASSWORD", "rtsp://192.0.2.10/stream", **kwargs)


@pytest.fixture
def short_timings(monkeypatch):
    """1 unit = 1 s, pulses of 0.05 to 0.3 s, so the tests run quickly."""
    monkeypatch.setattr(xm, "SECONDS_PER_UNIT", 1.0)
    monkeypatch.setattr(xm, "MIN_PULSE", 0.05)
    monkeypatch.setattr(xm, "MAX_PULSE", 0.3)


# -- driver and registry ---------------------------------------------------------------------------------
def test_driver_is_registered_with_its_values():
    driver = DRIVERS[DRIVER_ID]
    assert isinstance(driver, XiongMaiDriver) and get_driver(DRIVER_ID) is driver
    assert (driver.info.vendor, driver.info.model, driver.info.default_onvif_port) == ("XiongMai (iCSee)", "A28b", 8899)
    assert driver.info.label == "XiongMai iCSee A28b (ONVIF)" and len(driver.info.id) <= 20
    caps = driver.capabilities
    assert (caps.relative_move_native, caps.presets, caps.status_reliable, caps.stop_supported) == (
        False, "native", False, True)
    assert caps.motion_latency == 2.5
    assert caps.move_quantum == pytest.approx(xm.MIN_PULSE / xm.SECONDS_PER_UNIT)
    assert caps.move_quantum == pytest.approx(FIRST_PROBE)  # calibration's first probe is one pulse
    assert caps.nudge_fallback >= caps.move_quantum
    assert isinstance(driver.proxy, XiongMaiProxyHooks)


def test_driver_builds_a_client_that_matches_its_capabilities():
    driver = DRIVERS[DRIVER_ID]
    client = driver.create_client("cam", ConnectionSettings("192.0.2.10", 8899, "admin", "PASSWORD",
                                                            "rtsp://192.0.2.10/stream", profile_token="000"),
                                  persistent_stream=False)
    assert type(client) is XiongMaiCameraClient
    assert (client.host, client.port, client.profile_token, client.persistent_stream) == ("192.0.2.10", 8899, "000", False)
    assert client.motion_latency == driver.capabilities.motion_latency
    assert client.move_quantum == driver.capabilities.move_quantum == client.min_command
    assert client.last_move == (0.0, 0.0)


def test_registry_builds_the_xiongmai_client_for_a_stored_camera():
    credentials = CredentialService()
    camera = Camera(id="cam-xm", name="xm", adapter_type=DRIVER_ID, onvif_host="192.0.2.10", onvif_port=8899,
                    onvif_username="admin", onvif_password_enc=credentials.encrypt("PASSWORD"),
                    stream_url_enc=credentials.encrypt("rtsp://192.0.2.10/stream"),
                    snapshot_url_enc=credentials.encrypt(""), profile_token="000")
    try:
        assert type(registry.get_client(camera, credentials)) is XiongMaiCameraClient
    finally:
        registry.forget_client(camera.id)


# -- discovery ------------------------------------------------------------------------------------------
async def test_discover_lists_presets_and_does_not_trust_get_status():
    ptz = StubPtz(presets=[SimpleNamespace(token="1", Name="Gate"), SimpleNamespace(token="100", Name=None)])
    config = SimpleNamespace(DefaultContinuousPanTiltVelocitySpace="velocity", DefaultRelativePanTiltTranslationSpace="t",
                             DefaultAbsolutePanTiltPositionSpace="p")
    client = connected(new_client(), ptz, config)
    token, caps, presets = await client.discover()
    assert token == "000"
    assert caps == Capabilities(relative_move=True, continuous_move=True, absolute_move=False, status=False)
    assert [(p.token, p.name) for p in presets] == [("1", "Gate"), ("100", "100")]
    assert ptz.operations() == ["GetPresets"]  # no GetStatus, no RelativeMove probe


async def test_goto_preset_uses_onvif_goto_preset():
    ptz = StubPtz()
    client = connected(new_client(), ptz)
    await client.goto_preset("2")
    assert ptz.calls[0][:2] == ("GotoPreset", {"ProfileToken": "000", "PresetToken": "2"})


# -- emulated RelativeMove --------------------------------------------------------------------------------
def pulses(ptz: StubPtz) -> list[tuple[tuple[float, float], float]]:
    """(velocity, seconds until the Stop that followed) for each ContinuousMove."""
    out = []
    calls = ptz.calls
    for i, (operation, request, at) in enumerate(calls):
        if operation == "ContinuousMove":
            assert calls[i + 1][0] == "Stop", "every ContinuousMove is followed by Stop"
            pan_tilt = request["Velocity"]["PanTilt"]
            out.append(((pan_tilt["x"], pan_tilt["y"]), calls[i + 1][2] - at))
    return out


async def test_relative_move_is_continuous_move_then_stop_for_the_right_time(short_timings):
    ptz = StubPtz()
    client = connected(new_client(), ptz)
    moved = await client.relative_move(0.2, -0.1)
    assert ptz.operations() == ["ContinuousMove", "Stop", "ContinuousMove", "Stop"]  # pan, then tilt
    (pan_velocity, pan_seconds), (tilt_velocity, tilt_seconds) = pulses(ptz)
    assert pan_velocity == (0.5, 0.0) and tilt_velocity == (0.0, -0.5)
    assert pan_seconds == pytest.approx(0.2, abs=0.06) and tilt_seconds == pytest.approx(0.1, abs=0.06)
    assert moved == client.last_move
    assert moved[0] == pytest.approx(0.2, abs=0.06) and moved[1] == pytest.approx(-0.1, abs=0.06)
    assert ptz.calls[1][1] == {"ProfileToken": "000", "PanTilt": True, "Zoom": False}


async def test_a_long_move_is_split_into_pulses_below_the_camera_timeout(short_timings):
    ptz = StubPtz()
    client = connected(new_client(), ptz)
    moved = await client.relative_move(-0.5, 0.0)
    made = pulses(ptz)
    assert [v for v, _ in made] == [(-0.5, 0.0), (-0.5, 0.0)]
    assert all(seconds == pytest.approx(0.25, abs=0.06) for _, seconds in made)
    assert moved[0] == pytest.approx(-0.5, abs=0.1) and moved[1] == 0.0


async def test_moves_below_one_pulse_are_refused_or_skipped(short_timings):
    ptz = StubPtz()
    client = connected(new_client(), ptz)
    assert client.move_quantum == pytest.approx(0.05)
    with pytest.raises(MoveTooSmall):
        await client.relative_move(0.03, 0.0)
    assert ptz.calls == []
    await client.relative_move(0.1, 0.02)  # the tilt part is below half a pulse: pan only
    assert [v for v, _ in pulses(ptz)] == [(0.5, 0.0)]
    assert client.last_move[1] == 0.0


async def test_a_cancelled_move_still_stops_the_camera(short_timings):
    ptz = StubPtz()
    client = connected(new_client(), ptz)
    task = asyncio.create_task(client.relative_move(0.25, 0.0))
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert ptz.operations() == ["ContinuousMove", "Stop"]
    assert 0.0 <= client.last_move[0] < 0.25


async def test_a_refused_continuous_move_sends_no_stop(short_timings):
    ptz = StubPtz(errors={"ContinuousMove": onvif_fault("InvalidArgVal", "no")})
    client = connected(new_client(), ptz)
    with pytest.raises(CameraCommandError, match="refused ContinuousMove"):
        await client.relative_move(0.1, 0.0)
    assert ptz.operations() == ["ContinuousMove"]
    assert client.last_move == (0.0, 0.0)


async def test_a_failing_stop_is_sent_again_then_reported(short_timings):
    # A fault, not a connection error: after a connection error the client reconnects, which needs the network.
    ptz = StubPtz(errors={"Stop": onvif_fault("ActionFailed", "busy")})
    client = connected(new_client(), ptz)
    with pytest.raises(CameraCommandError, match="may still be moving"):
        await client.relative_move(0.1, 0.0)
    assert ptz.operations() == ["ContinuousMove", "Stop", "Stop"]


async def test_interrupt_stops_a_running_move_before_it_returns(short_timings):
    ptz = StubPtz()
    client = connected(new_client(), ptz)
    task = asyncio.create_task(client.relative_move(0.6, 0.2))  # two pan pulses, then tilt
    await asyncio.sleep(0.05)
    await client.interrupt()
    assert ptz.operations() == ["ContinuousMove", "Stop"]  # the Stop went out before interrupt() returned
    with pytest.raises(CameraCommandError, match="interrupted"):
        await task
    await asyncio.sleep(0.4)
    assert ptz.operations() == ["ContinuousMove", "Stop"]  # no later pulse
    await client.interrupt()  # nothing running: no request
    assert len(ptz.calls) == 2


async def test_a_new_move_ends_the_running_one_first(short_timings):
    ptz = StubPtz()
    client = connected(new_client(), ptz)
    first = asyncio.create_task(client.relative_move(0.6, 0.0))
    await asyncio.sleep(0.05)
    moved = await client.relative_move(-0.1, 0.0)
    with pytest.raises(CameraCommandError, match="interrupted"):
        await first
    assert ptz.operations() == ["ContinuousMove", "Stop", "ContinuousMove", "Stop"]  # never two at once
    assert [v for v, _ in pulses(ptz)] == [(0.5, 0.0), (-0.5, 0.0)]
    assert moved == client.last_move and moved[0] == pytest.approx(-0.1, abs=0.06)


async def test_a_stop_interrupted_by_a_cancel_is_still_waited_for(short_timings):
    ptz = StubPtz()
    client = connected(new_client(), ptz)
    slow_stop = ptz.Stop

    def stop(request):
        time.sleep(0.2)
        slow_stop(request)

    ptz.Stop = stop
    task = asyncio.create_task(client.relative_move(0.05, 0.0))
    await asyncio.sleep(0.1)  # inside the Stop at the end of the pulse
    await client.interrupt()
    assert ptz.operations() == ["ContinuousMove", "Stop"]
    with pytest.raises(CameraCommandError):
        await task


# -- pictures -----------------------------------------------------------------------------------------------
async def test_snapshot_keeps_the_ptz_lens_of_the_stacked_frame(monkeypatch):
    stacked = np.zeros((2592, 2304, 3), np.uint8)
    stacked[1296:] = 255  # bottom half: the PTZ lens

    async def frame(self):
        return stacked

    monkeypatch.setattr(StreamPictures, "snapshot", frame)
    picture = await new_client().snapshot()
    assert picture.shape == (1296, 2304, 3) and picture.min() == 255


# -- the proxy ------------------------------------------------------------------------------------------
OPTIONS = (
    f'<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="{SOAP12}" xmlns:tptz="{TPTZ}" xmlns:tt="{TT}">'
    "<s:Body><tptz:GetConfigurationOptionsResponse><tptz:PTZConfigurationOptions><tt:Spaces>"
    "<tt:AbsolutePanTiltPositionSpace><tt:URI>abs-pt</tt:URI></tt:AbsolutePanTiltPositionSpace>"
    "<tt:AbsoluteZoomPositionSpace><tt:URI>abs-zoom</tt:URI></tt:AbsoluteZoomPositionSpace>"
    "<tt:RelativePanTiltTranslationSpace><tt:URI>rel-pt</tt:URI></tt:RelativePanTiltTranslationSpace>"
    "<tt:RelativeZoomTranslationSpace><tt:URI>rel-zoom</tt:URI></tt:RelativeZoomTranslationSpace>"
    "<tt:ContinuousPanTiltVelocitySpace><tt:URI>cont-pt</tt:URI></tt:ContinuousPanTiltVelocitySpace>"
    "<tt:ContinuousZoomVelocitySpace><tt:URI>cont-zoom</tt:URI></tt:ContinuousZoomVelocitySpace>"
    "<tt:PanTiltSpeedSpace><tt:URI>speed</tt:URI></tt:PanTiltSpeedSpace>"
    "</tt:Spaces><tt:PTZTimeout><tt:Min>PT1S</tt:Min><tt:Max>PT60S</tt:Max></tt:PTZTimeout>"
    "</tptz:PTZConfigurationOptions></tptz:GetConfigurationOptionsResponse></s:Body></s:Envelope>"
).encode()


def space_names(content: bytes) -> list[str]:
    spaces = ET.fromstring(content).find(f".//{{{TT}}}Spaces")
    return [child.tag.rsplit("}", 1)[-1] for child in spaces]


def test_hide_spaces_keeps_only_continuous_and_speed_spaces():
    rewritten = hide_spaces(OPTIONS)
    assert rewritten.startswith(b"<?xml")
    assert space_names(rewritten) == ["ContinuousPanTiltVelocitySpace", "ContinuousZoomVelocitySpace", "PanTiltSpeedSpace"]
    assert ET.fromstring(rewritten).find(f".//{{{TT}}}PTZTimeout/{{{TT}}}Max").text == "PT60S"
    assert hide_spaces(b"not xml <") == b"not xml <"
    plain = b'<a xmlns="urn:x"><b/></a>'
    assert hide_spaces(plain) is plain


def frigate(operation: str, inner: str = "") -> bytes:
    """A request the way Zeep writes it."""
    return (f'<soap-env:Envelope xmlns:soap-env="{SOAP12}"><soap-env:Header><Security>token</Security></soap-env:Header>'
            f'<soap-env:Body><ns0:{operation} xmlns:ns0="{TPTZ}">{inner}</ns0:{operation}></soap-env:Body>'
            "</soap-env:Envelope>").encode()


class Upstream:
    """The camera behind the proxy: records each operation and answers 200 (GetConfigurationOptions with OPTIONS)."""

    def __init__(self):
        self.operations = []
        self.times = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        operation = parse_soap(request.content, {}, request.url.path).operation
        self.operations.append(operation)
        self.times.append(time.monotonic())
        if operation in ("RelativeMove", "AbsoluteMove"):
            raise AssertionError(f"{operation} reached the camera")
        body = OPTIONS if operation == "GetConfigurationOptions" else (
            f'<s:Envelope xmlns:s="{SOAP12}" xmlns:tptz="{TPTZ}"><s:Body><tptz:{operation}Response/></s:Body></s:Envelope>'
        ).encode()
        return httpx.Response(200, content=body, headers={"content-type": "application/soap+xml"})


class Service:
    def __init__(self):
        self.started = []

    async def start_alignment(self, camera_id, preset_id, *, skip_goto=False, source="ui"):
        self.started.append((camera_id, preset_id, skip_goto))


@pytest.fixture
async def proxy(request):
    """A XiongMai camera behind the proxy. Yields (http client for Frigate, upstream, the registry's client stub)."""
    nudge = getattr(request, "param", False)
    credentials = CredentialService()
    db = SessionLocal()
    camera = Camera(name="icsee", adapter_type=DRIVER_ID, onvif_host="192.0.2.10", onvif_port=8899,
                    onvif_username="admin", onvif_password_enc=credentials.encrypt("PASSWORD"),
                    stream_url_enc=credentials.encrypt("rtsp://192.0.2.10/stream"),
                    snapshot_url_enc=credentials.encrypt(""), profile_token="000", proxy_port=2300,
                    nudge_enabled=nudge)
    db.add(camera)
    db.commit()
    db.refresh(camera)
    db.close()
    ptz = StubPtz()
    ptz.client = connected(registry.get_client(camera, credentials), ptz)
    upstream = Upstream()
    manager = ProxyManager(Service(), JobManager(), credentials)
    manager.http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    transport = httpx.ASGITransport(app=create_proxy_app(camera.id, manager))
    async with httpx.AsyncClient(transport=transport, base_url="http://proxy.local:2300") as http:
        yield http, upstream, ptz
    await manager.http.aclose()
    registry.forget_client(camera.id)


async def test_relative_and_absolute_moves_never_reach_the_camera(proxy):
    http, upstream, ptz = proxy
    for operation in ("RelativeMove", "AbsoluteMove"):
        response = await http.post("/onvif/ptz_service", content=frigate(
            operation, f'<ns0:ProfileToken>000</ns0:ProfileToken><ns0:Translation><ns1:PanTilt xmlns:ns1="{TT}" '
                       'x="0.1" y="0"/></ns0:Translation>'))
        assert response.status_code == 500 and b"ActionNotSupported" in response.content, operation
        assert ET.fromstring(response.content).find(f".//{{{SOAP12}}}Fault") is not None
    assert upstream.operations == [] and ptz.calls == []


async def test_other_requests_are_forwarded(proxy):
    http, upstream, ptz = proxy
    velocity = f'<ns0:Velocity><ns1:PanTilt xmlns:ns1="{TT}" x="0.5" y="0"/></ns0:Velocity>'
    for operation, inner in [("GetProfiles", ""), ("GetPresets", ""), ("GetStatus", ""), ("ContinuousMove", velocity),
                             ("Stop", ""), ("SetPreset", ""), ("RemovePreset", ""),
                             ("GotoPreset", "<ns0:PresetToken>1</ns0:PresetToken>")]:
        response = await http.post("/onvif/ptz_service", content=frigate(operation, inner))
        assert response.status_code == 200, operation
    assert upstream.operations == ["GetProfiles", "GetPresets", "GetStatus", "ContinuousMove", "Stop", "SetPreset",
                                   "RemovePreset", "GotoPreset"]
    assert ptz.calls == []  # the app's own client was not used


async def test_configuration_options_reach_frigate_without_relative_or_absolute_spaces(proxy):
    http, upstream, _ = proxy
    response = await http.post("/onvif/ptz_service", content=frigate("GetConfigurationOptions"))
    assert upstream.operations == ["GetConfigurationOptions"]
    assert space_names(response.content) == ["ContinuousPanTiltVelocitySpace", "ContinuousZoomVelocitySpace",
                                             "PanTiltSpeedSpace"]


@pytest.mark.parametrize("proxy", [True], indirect=True)
async def test_a_tapped_arrow_becomes_an_emulated_move_not_a_relative_move(proxy):
    http, upstream, ptz = proxy
    velocity = f'<ns0:Velocity><ns1:PanTilt xmlns:ns1="{TT}" x="-0.5" y="0"/></ns0:Velocity>'
    await http.post("/onvif/ptz_service", content=frigate("ContinuousMove", velocity))
    await http.post("/onvif/ptz_service", content=frigate("Stop"))  # within the tap window: a nudge
    assert upstream.operations == []
    assert ptz.operations() == ["ContinuousMove", "Stop"]
    assert ptz.calls[0][1]["Velocity"]["PanTilt"]["x"] == -xm.PULSE_SPEED


@pytest.mark.parametrize("operation, inner", [
    ("ContinuousMove", f'<ns0:Velocity><ns1:PanTilt xmlns:ns1="{TT}" x="0.5" y="0"/></ns0:Velocity>'),
    ("Stop", ""),
    ("GotoPreset", "<ns0:PresetToken>1</ns0:PresetToken>"),
])
async def test_frigate_control_ends_the_apps_move_before_it_is_forwarded(proxy, short_timings, operation, inner):
    http, upstream, ptz = proxy
    move = asyncio.create_task(ptz.client.relative_move(0.6, 0.0))  # alignment or a nudge, two pulses
    await asyncio.sleep(0.05)
    response = await http.post("/onvif/ptz_service", content=frigate(operation, inner))
    assert response.status_code == 200
    with pytest.raises(CameraCommandError, match="interrupted"):
        await move
    assert upstream.operations == [operation]
    assert ptz.operations() == ["ContinuousMove", "Stop"]
    assert ptz.calls[-1][2] < upstream.times[0]  # the app's Stop reached the camera before Frigate's request
    await asyncio.sleep(0.4)
    assert ptz.operations() == ["ContinuousMove", "Stop"]  # and no later pulse undid it
