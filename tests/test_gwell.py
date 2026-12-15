"""Gwell / Yoosee A28b driver: SOAP dialect, emulated moves, proxy answers, virtual presets and the migration.

A fake camera stands in for the real one everywhere: it records every request and, like the real firmware,
drops the connection on the calls the camera cannot answer. Nothing here talks to the network.
"""

import asyncio
import sqlite3
import time
import xml.etree.ElementTree as ET

import httpx
import numpy as np
import pytest
from sqlalchemy import create_engine, inspect

from app.camera import registry
from app.camera.base import CameraCommandError, Capabilities, MoveTooSmall
from app.camera.drivers import DRIVERS
from app.camera.drivers.gwell_yoosee_a28b import client as gwell
from app.camera.drivers.gwell_yoosee_a28b.client import GwellCameraClient, ptz_lens
from app.camera.drivers.gwell_yoosee_a28b.soap import (
    augment_profiles,
    canonical_continuous_move,
    continuous_move_body,
    envelope,
    operation_name,
    parse_continuous_move,
)
from app.camera.onvif.soap import SOAP12, TPTZ, TT
from app.camera.pictures import StreamPictures
from app.camera.simulator import SimulatorCameraClient
from app.config import get_settings
from app.control import motion, settle
from app.control.calibration import calibrate
from app.control.jobs import Job, JobManager
from app.control.references import build_target
from app.core.credentials import CredentialService
from app.database import SessionLocal, add_missing_columns
from app.main import app
from app.models import Camera, Preset
from app.proxy.passthrough import ProxyManager, create_proxy_app

# Captured on 2026-10-13 from Frigate 0.16 (Zeep 4.3.3) through the onvif-shim. The camera answers 200 to this
# body but does not move: it ignores the x/y attributes when PanTilt carries its own xmlns declaration.
ZEEP_BODY = (
    b"<?xml version='1.0' encoding='utf-8'?>\n"
    b'<soap-env:Envelope xmlns:soap-env="http://www.w3.org/2003/05/soap-envelope" '
    b'xmlns:wsnt="http://docs.oasis-open.org/wsn/b-2" xmlns:wsa="http://www.w3.org/2005/08/addressing">'
    b"<soap-env:Header><wsa:Action>http://www.onvif.org/ver20/ptz/wsdl/ContinuousMove</wsa:Action>"
    b"<wsa:MessageID>urn:uuid:5b285597-9625-4446-b3ee-ac892943bcd0</wsa:MessageID>"
    b"<wsa:To>http://onvif-shim:8002/onvif/deviceio_service</wsa:To>"
    b'<wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">'
    b"<wsse:UsernameToken><wsse:Username>admin</wsse:Username>"
    b'<wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">yyrmrIK+2NqEBYAbxYABJxUt5Rk=</wsse:Password>'
    b'<wsse:Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">ybQU8eL4i5jKeeoxbnjUhg==</wsse:Nonce>'
    b'<wsu:Created xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">2026-10-14T01:12:15+00:00</wsu:Created>'
    b"</wsse:UsernameToken></wsse:Security></soap-env:Header>"
    b'<soap-env:Body><ns0:ContinuousMove xmlns:ns0="http://www.onvif.org/ver20/ptz/wsdl">'
    b"<ns0:ProfileToken>IPCProfilesToken0</ns0:ProfileToken><ns0:Velocity>"
    b'<ns1:PanTilt xmlns:ns1="http://www.onvif.org/ver10/schema" x="-0.5" y="0"/>'
    b"</ns0:Velocity></ns0:ContinuousMove></soap-env:Body></soap-env:Envelope>"
)

# The PTZConfiguration the camera reports: no Default*Space, which makes Frigate reject the profile.
PROFILES = (
    b'<?xml version="1.0" encoding="UTF-8"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" '
    b'xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><SOAP-ENV:Body>'
    b'<trt:GetProfilesResponse><trt:Profiles fixed="true" token="IPCProfilesToken0"><tt:Name>MainStream</tt:Name>'
    b'<tt:PTZConfiguration token="PTZConfigToken"><tt:Name>PTZConfig</tt:Name><tt:UseCount>2</tt:UseCount>'
    b"<tt:NodeToken>PTZConfigNodeToken</tt:NodeToken></tt:PTZConfiguration></trt:Profiles>"
    b'<trt:Profiles fixed="true" token="IPCProfilesToken1"><tt:Name>SubStream</tt:Name></trt:Profiles>'
    b"</trt:GetProfilesResponse></SOAP-ENV:Body></SOAP-ENV:Envelope>"
)
DROPS_CONNECTION = {"Stop", "RelativeMove", "AbsoluteMove", "GotoHomePosition", "GetStatus", "GetNodes",
                    "GetConfigurations", "GetPresets", "GetServiceCapabilities", "GotoPreset", "SetPreset"}


class FakeCamera:
    """Answers like a Gwell camera and records (start, end, path, operation, body) for every request."""

    def __init__(self, delay: float = 0.0, down: bool = False):
        self.delay = delay
        self.down = down
        self.calls: list[tuple[float, float, str, str, bytes]] = []
        self.headers: list[httpx.Headers] = []

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        started = time.monotonic()
        operation = operation_name(request.content)
        if self.delay:
            await asyncio.sleep(self.delay)
        self.calls.append((started, time.monotonic(), request.url.path, operation, request.content))
        self.headers.append(request.headers)
        if self.down:
            raise httpx.ConnectError("No route to host")
        if operation in DROPS_CONNECTION:
            raise httpx.RemoteProtocolError("Server disconnected without sending a response.")
        if operation == "GetProfiles":
            return httpx.Response(200, content=PROFILES, headers={"content-type": "application/soap+xml"})
        if operation == "GetCapabilities":  # one address names a stale IP, as on some units
            return httpx.Response(200, content=envelope(
                "<tds:GetCapabilitiesResponse><tt:XAddr>http://10.0.0.9:5000/onvif/device_service</tt:XAddr>"
                "<tt:XAddr>http://192.0.2.33:5000/onvif/ptz_service</tt:XAddr></tds:GetCapabilitiesResponse>"),
                headers={"content-type": "application/soap+xml"})
        return httpx.Response(200, content=envelope(f"<tptz:{operation}Response/>"),
                              headers={"content-type": "application/soap+xml"})

    def moves(self) -> list[tuple[str, str]]:
        return [parse_continuous_move(c[4])[1:] for c in self.calls if c[3] == "ContinuousMove"]

    def operations(self) -> list[str]:
        return [c[3] for c in self.calls]


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    """Short bursts so the timing tests run in a fraction of a second: one unit = 1 s, one burst = 0.05 s."""
    monkeypatch.setattr(gwell, "REPEAT_INTERVAL", 0.02)
    monkeypatch.setattr(gwell, "BURST_SECONDS", 0.05)
    monkeypatch.setattr(gwell, "SECONDS_PER_UNIT", 1.0)
    monkeypatch.setattr(gwell, "MAX_HOLD", 2.0)
    monkeypatch.setattr(motion, "COMPOSITE_PAUSE", 0.0)
    monkeypatch.setattr(settle, "POLL_INTERVAL", 0.0)


def make_client(camera: FakeCamera, **kwargs) -> GwellCameraClient:
    kwargs.setdefault("profile_token", "IPCProfilesToken0")
    return GwellCameraClient("10.0.0.9", 5000, "admin", kwargs.pop("password", "secret"), "rtsp://x/onvif1",
                             persistent_stream=False, transport=httpx.MockTransport(camera), **kwargs)


# -- SOAP dialect (ported from the onvif-shim tests) -----------------------------------------------------
def test_zeep_body_is_rewritten_to_camera_dialect():
    out = canonical_continuous_move(ZEEP_BODY)
    assert b"<tptz:ContinuousMove>" in out
    assert b"<tptz:ProfileToken>IPCProfilesToken0</tptz:ProfileToken>" in out
    assert b'<tt:PanTilt x="-0.5" y="0"/>' in out
    body = out.split(b"Body>")[1]
    assert b"xmlns" not in body  # namespace declarations live on the Envelope only
    assert b"ns0:" not in out and b"ns1:" not in out and b"Security" not in out


def test_canonical_move_keeps_velocity_and_token_of_other_values():
    source = ZEEP_BODY.replace(b'x="-0.5" y="0"', b'y="0.5" x="0"').replace(b"IPCProfilesToken0", b"IPCProfilesToken1")
    out = canonical_continuous_move(source)
    assert b"<tptz:ProfileToken>IPCProfilesToken1</tptz:ProfileToken>" in out
    assert b'<tt:PanTilt x="0" y="0.5"/>' in out


def test_already_canonical_body_keeps_its_values():
    source = (
        b'<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" '
        b'xmlns:tt="http://www.onvif.org/ver10/schema"><s:Body><tptz:ContinuousMove>'
        b"<tptz:ProfileToken>IPCProfilesToken0</tptz:ProfileToken><tptz:Velocity>"
        b'<tt:PanTilt x="1.0" y="-1.0"/></tptz:Velocity></tptz:ContinuousMove></s:Body></s:Envelope>'
    )
    assert b'<tt:PanTilt x="1.0" y="-1.0"/>' in canonical_continuous_move(source)


def test_body_without_pantilt_raises():
    with pytest.raises(ValueError):
        canonical_continuous_move(b"<s:Envelope><s:Body><tptz:ContinuousMove/></s:Body></s:Envelope>")


def test_velocity_zero_is_never_written_negative():
    assert '<tt:PanTilt x="0.00" y="0.00"/>' in continuous_move_body("t", -0.0, -0.004)


def test_operation_name_ignores_prefixes():
    assert operation_name(ZEEP_BODY) == "ContinuousMove"


def test_profiles_get_the_ptz_defaults_frigate_needs():
    out = augment_profiles(PROFILES)
    root = ET.fromstring(out)
    config = root.find(f".//{{{TT}}}PTZConfiguration")
    names = [child.tag.rsplit("}", 1)[-1] for child in config]
    assert names == ["Name", "UseCount", "NodeToken", "DefaultContinuousPanTiltVelocitySpace", "DefaultPTZSpeed",
                     "DefaultPTZTimeout"]
    assert augment_profiles(out) == out  # a configuration that has them is left alone


# -- client: envelopes, discovery and the serialised mover -----------------------------------------------
async def test_client_sends_canonical_envelopes_with_ws_security():
    camera = FakeCamera()
    client = make_client(camera)
    await client.continuous_move(0.5, 0)
    await asyncio.sleep(0.01)
    await client.stop()
    start, end, path, operation, body = camera.calls[0]
    assert (path, operation) == ("/onvif/ptz_service", "ContinuousMove")
    head, inner = body.split(b"<s:Body>")
    assert f'xmlns:tt="{TT}"'.encode() in head and f'xmlns:tptz="{TPTZ}"'.encode() in head
    assert f'xmlns:s="{SOAP12}"'.encode() in head
    assert b"PasswordDigest" in head and b"<wsse:Username>admin</wsse:Username>" in head
    assert b'<tt:PanTilt x="0.50" y="0.00"/>' in inner and b"xmlns" not in inner
    assert ET.fromstring(body).find(f".//{{{TT}}}PanTilt").attrib == {"x": "0.50", "y": "0.00"}
    assert "Stop" not in camera.operations()  # the camera drops the connection on Stop


async def test_no_ws_security_without_a_password():
    camera = FakeCamera()
    await make_client(camera, password="").relative_move(0.1, 0)
    assert all(b"Security" not in c[4] for c in camera.calls)


async def test_discover_reads_profiles_only_and_reports_virtual_presets():
    camera = FakeCamera()
    token, capabilities, presets = await make_client(camera, profile_token="IPCProfilesToken1").discover()
    assert token == "IPCProfilesToken1" and presets == []
    assert capabilities.relative_move and capabilities.continuous_move and not capabilities.status
    assert [(c[2], c[3]) for c in camera.calls] == [("/onvif/media_service", "GetProfiles")]
    assert (await make_client(camera, profile_token=None).discover())[0] == "IPCProfilesToken0"
    assert (await make_client(camera, profile_token="gone").discover())[0] == "IPCProfilesToken0"


async def test_hold_repeats_until_stop_and_never_overlaps_calls():
    camera = FakeCamera(delay=0.01)
    client = make_client(camera)
    await client.continuous_move(-1.0, 0.0)
    assert client.moving
    probe = asyncio.create_task(client.discover())  # another call while the hold runs must wait its turn
    await asyncio.sleep(0.3)
    await client.stop()
    stopped = time.monotonic()
    await probe
    await asyncio.sleep(0.1)  # a request already on its way when stop() came still finishes
    count = len(camera.moves())
    assert all(c[0] < stopped for c in camera.calls if c[3] == "ContinuousMove")  # nothing is sent after stop()
    assert 7 <= count <= 16  # one call about every 0.02 s plus the 0.01 s answer
    sends = [c[0] for c in camera.calls if c[3] == "ContinuousMove"]
    assert all(b - a >= 0.02 - 0.002 for a, b in zip(sends, sends[1:], strict=False))
    spans = sorted((c[0], c[1]) for c in camera.calls)
    assert all(next_start >= end - 0.001 for (_, end), (next_start, _) in zip(spans, spans[1:], strict=False))
    assert set(camera.moves()) == {("-1.00", "0.00")}
    assert not client.moving and client.pose[0] < 0 and client.pose[1] == 0


async def test_hold_stops_by_itself_after_the_cap_and_zero_velocity_stops(monkeypatch):
    monkeypatch.setattr(gwell, "MAX_HOLD", 0.15)
    camera = FakeCamera()
    client = make_client(camera)
    await client.continuous_move(0.3, 0.3)
    await asyncio.sleep(0.4)
    count = len(camera.moves())
    assert 3 <= count <= 10 and not client.moving
    await client.continuous_move(0.0, 0.5)
    await client.continuous_move(0.0, 0.0)  # zero velocity == stop
    await asyncio.sleep(0.1)
    assert len(camera.moves()) <= count + 1 and not client.moving


async def test_relative_move_is_timed_continuous_move_pan_then_tilt():
    camera = FakeCamera()
    client = make_client(camera)
    started = time.monotonic()
    moved = await client.relative_move(0.4, -0.2)
    elapsed = time.monotonic() - started
    assert 0.5 <= elapsed <= 0.85  # 0.4 s of pan, then 0.2 s of tilt, each ends when its last burst does
    directions = camera.moves()
    first_tilt = directions.index(("0.00", "-1.00"))
    assert set(directions[:first_tilt]) == {("1.00", "0.00")} and set(directions[first_tilt:]) == {("0.00", "-1.00")}
    assert moved == client.last_move
    assert moved[0] == pytest.approx(0.4, abs=0.03) and moved[1] == pytest.approx(-0.2, abs=0.03)
    assert client.pose == pytest.approx(list(moved))
    assert not client.moving


async def test_smallest_move_is_one_burst_and_motion_rounds_smaller_ones_to_it():
    camera = FakeCamera()
    client = make_client(camera)
    assert client.min_command == client.move_quantum == pytest.approx(0.05)
    with pytest.raises(MoveTooSmall):
        await client.relative_move(0.02, 0.0)
    assert camera.calls == []
    # Two steps cannot make a net move below one burst, so motion never tries.
    assert await motion.move_by(client, 0.02, 0.0) == 0  # below half a burst: nothing
    assert camera.calls == []
    assert await motion.move_by(client, -0.03, 0.01) == 1  # rounded up to one burst, the same way
    assert {x for x, _ in camera.moves()} == {"-1.00"}
    assert client.last_move[0] == pytest.approx(-0.05, abs=0.01)
    camera.calls.clear()
    await client.relative_move(0.3, 0.01)  # the tilt part is below half a burst: skipped
    assert {y for _, y in camera.moves()} == {"0.00"}


async def test_moves_and_pose_agree_when_calls_take_longer_than_a_burst():
    # The camera answers after 0.08 s but a burst lasts 0.05 s: the motor pauses between bursts.
    camera = FakeCamera(delay=0.08)
    client = make_client(camera)
    moved = await client.relative_move(0.4, 0.0)
    assert moved[0] == pytest.approx(0.4, abs=0.03)
    assert client.pose[0] == pytest.approx(moved[0])
    assert len(camera.moves()) == 8  # 0.4 s of motor in 0.05 s bursts, not 0.4 s of wall time
    poses = {"vp1": (-0.3, 0.0)}
    client._preset_pose = poses.get
    await client.goto_preset("vp1")
    assert client.pose[0] == pytest.approx(-0.3, abs=0.03)


async def test_a_burst_already_sent_counts_when_stop_cuts_its_call_short():
    camera = FakeCamera(delay=0.05)
    client = make_client(camera)
    await client.continuous_move(1.0, 0.0)
    await asyncio.sleep(0.02)  # the first request is on its way
    await client.stop()
    await asyncio.sleep(0.08)
    assert len(camera.moves()) == 1 and client.pose[0] == pytest.approx(0.05)


async def test_stop_wins_over_moves_that_arrive_with_it():
    camera = FakeCamera(delay=0.01)
    client = make_client(camera)
    await asyncio.gather(client.continuous_move(1.0, 0.0), client.continuous_move(0.0, 1.0), client.stop())
    await asyncio.sleep(0.1)
    assert not client.moving
    count = len(camera.moves())
    await asyncio.sleep(0.1)
    assert len(camera.moves()) == count


async def test_closing_the_client_ends_its_hold():
    camera = FakeCamera(delay=0.01)
    client = make_client(camera)
    await client.continuous_move(1.0, 0.0)
    await asyncio.sleep(0.05)
    client.close()
    await asyncio.sleep(0.05)
    count = len(camera.moves())
    await asyncio.sleep(0.1)
    assert len(camera.moves()) == count and not client.moving


async def test_holding_against_an_end_stop_does_not_push_the_pose_past_the_travel(monkeypatch):
    monkeypatch.setattr(gwell, "TRAVEL_SECONDS", (0.2, 0.2))
    client = make_client(FakeCamera(), pose=(0.1, 0.0))
    await client.continuous_move(1.0, 0.0)
    await asyncio.sleep(0.4)
    await client.stop()
    assert client.pose[0] == pytest.approx(0.3)  # at most 0.2 from where it started
    await client.relative_move(-0.1, 0.0)
    assert client.pose[0] == pytest.approx(0.2, abs=0.03)


async def test_a_job_cancelled_mid_command_ends_as_cancelled():
    manager = JobManager()

    async def work(job):
        await asyncio.sleep(10)  # a long camera command that ignores the cancel token
        return {}

    job = await manager.start("cam", "align", work)
    await asyncio.sleep(0)
    await manager.cancel("cam", "Frigate requested another preset", wait=True, timeout=0.05)
    await asyncio.sleep(0)
    assert job.state == "cancelled" and not manager.is_running("cam")


async def test_a_held_move_interrupts_an_emulated_move():
    camera = FakeCamera()
    client = make_client(camera)
    move = asyncio.create_task(client.relative_move(1.0, 0.0))
    await asyncio.sleep(0.1)
    await client.continuous_move(0.0, 1.0)
    with pytest.raises(CameraCommandError, match="interrupted"):
        await move
    await asyncio.sleep(0.05)
    await client.stop()
    assert ("0.00", "1.00") in camera.moves()


async def test_goto_preset_moves_open_loop_by_the_pose_difference():
    camera = FakeCamera()
    poses = {"vp1": (0.25, 0.1)}
    client = make_client(camera, pose=(-0.05, 0.2), preset_pose=poses.get)
    await client.goto_preset("vp1")
    assert client.pose == pytest.approx([0.25, 0.1], abs=0.03)
    assert camera.moves()[0] == ("1.00", "0.00") and camera.moves()[-1] == ("0.00", "-1.00")
    with pytest.raises(CameraCommandError, match="no stored position"):
        await client.goto_preset("unknown")


async def test_stacked_dual_lens_frames_keep_only_the_ptz_lens(monkeypatch):
    stacked = np.zeros((976, 864, 3), np.uint8)
    stacked[488:] = 200  # bottom half: the lens that moves
    assert ptz_lens(stacked).shape == (488, 864, 3) and ptz_lens(stacked).min() == 200
    single = np.zeros((488, 864, 3), np.uint8)
    assert ptz_lens(single) is single
    assert ptz_lens(np.zeros((2160, 1920), np.uint8)).shape == (1080, 1920)

    async def stacked_picture(self):
        return stacked

    monkeypatch.setattr(StreamPictures, "snapshot", stacked_picture)
    assert (await make_client(FakeCamera()).snapshot()).shape == (488, 864, 3)


async def test_calibration_never_probes_below_the_move_quantum():
    SimulatorCameraClient.reset("quantum", seed=7)
    client = SimulatorCameraClient("quantum")
    client.move_quantum = 0.03
    calibration = await calibrate(client, 0.0, 2.0, Job(camera_id="quantum", kind="calibrate"))
    sizes = [max(abs(m[1]), abs(m[2])) for m in client.state.moves if m[0] == "relative"]
    assert min(sizes) >= 0.03 - 1e-9
    assert min(calibration.min_step) >= 0.03


# -- the proxy, with Frigate's requests --------------------------------------------------------------------
def gwell_camera(**extra) -> Camera:
    credentials = CredentialService()
    db = SessionLocal()
    camera = Camera(name=extra.pop("name", "a28b"), adapter_type="gwell_yoosee_a28b", onvif_host="10.0.0.9",
                    onvif_port=5000, onvif_username="admin", onvif_password_enc=credentials.encrypt("secret"),
                    snapshot_url_enc=credentials.encrypt("http://go2rtc.local/frame.jpeg"),
                    profile_token="IPCProfilesToken0", proxy_port=extra.pop("proxy_port", 2200), **extra)
    db.add(camera)
    db.commit()
    db.refresh(camera)
    db.close()
    return camera


def add_preset(camera_id: str, token: str, name: str, pose: tuple[float, float] | None, kind: str = "virtual") -> str:
    db = SessionLocal()
    preset = Preset(camera_id=camera_id, token=token, name=name, kind=kind,
                    pose_pan=pose[0] if pose else None, pose_tilt=pose[1] if pose else None)
    db.add(preset)
    db.commit()
    preset_id = preset.id
    db.close()
    return preset_id


def shared_client(camera: Camera, fake: FakeCamera) -> GwellCameraClient:
    """The registry's client for this camera (the one the proxy and the API use), wired to the fake camera."""
    client = registry.get_client(camera, CredentialService())
    client._transport = httpx.MockTransport(fake)
    return client


def frigate(operation: str, inner: str = "") -> bytes:
    """A request the way Zeep writes it: prefixes declared on the elements, WS-Security in the header."""
    return (f'<soap-env:Envelope xmlns:soap-env="{SOAP12}"><soap-env:Header><Security>token</Security></soap-env:Header>'
            f'<soap-env:Body><ns0:{operation} xmlns:ns0="{TPTZ}">{inner}</ns0:{operation}></soap-env:Body>'
            "</soap-env:Envelope>").encode()


class Service:
    def __init__(self):
        self.started = []

    async def start_alignment(self, camera_id, preset_id, *, skip_goto=False, source="ui"):
        self.started.append((camera_id, preset_id, skip_goto, source))


@pytest.fixture
async def proxy():
    """A Gwell camera behind the proxy. Yields (http client for Frigate, upstream fake, camera fake, camera, service)."""
    camera = gwell_camera()
    add_preset(camera.id, "vp1", "Door", (0.1, 0.0))
    add_preset(camera.id, "vp2", "Gate & yard", (-0.1, 0.05))
    fake = FakeCamera()
    client = shared_client(camera, fake)
    upstream = FakeCamera()
    service = Service()
    manager = ProxyManager(service, JobManager(), CredentialService())
    manager.http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    transport = httpx.ASGITransport(app=create_proxy_app(camera.id, manager))
    async with httpx.AsyncClient(transport=transport, base_url="http://proxy.local:2200") as http:
        yield http, upstream, fake, camera, service, client
    await client.stop()
    await manager.http.aclose()
    registry.forget_client(camera.id)


INTERCEPTED = ["GetNodes", "GetNode", "GetConfigurations", "GetConfiguration", "GetConfigurationOptions", "GetStatus",
               "GetServiceCapabilities", "GetSystemDateAndTime", "GetPresets", "Stop", "RelativeMove", "AbsoluteMove",
               "GotoHomePosition", "SetHomePosition", "SetPreset", "RemovePreset"]


async def test_intercepted_requests_never_reach_the_camera(proxy):
    http, upstream, fake, *_ = proxy
    answers = {}
    for operation in INTERCEPTED:
        answers[operation] = await http.post("/onvif/ptz_service", content=frigate(operation))
    assert upstream.calls == [] and fake.calls == []
    for operation in ("RelativeMove", "AbsoluteMove", "GotoHomePosition", "SetHomePosition", "SetPreset", "RemovePreset"):
        assert answers[operation].status_code == 500 and b"ActionNotSupported" in answers[operation].content
    for operation in set(INTERCEPTED) - {"RelativeMove", "AbsoluteMove", "GotoHomePosition", "SetHomePosition",
                                         "SetPreset", "RemovePreset"}:
        response = answers[operation]
        assert response.status_code == 200, operation
        root = ET.fromstring(response.content)  # well formed
        assert root.find(f".//{{{SOAP12}}}Body")[0].tag.endswith(f"{operation}Response")
    presets = ET.fromstring(answers["GetPresets"].content).findall(f".//{{{TPTZ}}}Preset")
    assert [(p.get("token"), p.find(f"{{{TT}}}Name").text) for p in presets] == [("vp1", "Door"), ("vp2", "Gate & yard")]
    nodes = ET.fromstring(answers["GetNodes"].content)
    assert nodes.find(f".//{{{TT}}}MaximumNumberOfPresets").text == "2"
    options = ET.fromstring(answers["GetConfigurationOptions"].content)
    assert options.find(f".//{{{TT}}}ContinuousPanTiltVelocitySpace") is not None  # Frigate's "pt" feature
    assert b"IDLE" in answers["GetStatus"].content


async def test_frigate_held_arrow_drives_the_shared_repeat_loop(proxy):
    http, upstream, fake, camera, _, client = proxy
    velocity = '<ns0:Velocity><ns1:PanTilt xmlns:ns1="http://www.onvif.org/ver10/schema" x="-0.5" y="0"/></ns0:Velocity>'
    response = await http.post("/onvif/deviceio_service", content=frigate("ContinuousMove", velocity))
    assert response.status_code == 200 and b"ContinuousMoveResponse" in response.content
    await asyncio.sleep(0.15)
    status = await http.post("/onvif/ptz_service", content=frigate("GetStatus"))
    assert b"MOVING" in status.content
    stopped = await http.post("/onvif/ptz_service", content=frigate("Stop"))
    assert stopped.status_code == 200 and b"StopResponse" in stopped.content
    count = len(fake.moves())
    await asyncio.sleep(0.1)
    assert count >= 3 and len(fake.moves()) == count
    assert upstream.calls == []  # moved through the client, not forwarded
    assert set(fake.operations()) == {"ContinuousMove"}  # Stop never reaches the camera
    body = fake.calls[0][4]
    assert b'<tt:PanTilt x="-0.50" y="0.00"/>' in body and b"xmlns" not in body.split(b"<s:Body>")[1]
    assert all(c[2] == "/onvif/ptz_service" for c in fake.calls)  # whatever path Frigate used


async def test_get_profiles_is_forwarded_with_ptz_defaults_added(proxy):
    http, upstream, *_ = proxy
    response = await http.post("/onvif/media_service", content=frigate("GetProfiles"))
    assert [c[3] for c in upstream.calls] == ["GetProfiles"]
    assert upstream.calls[0][4] == frigate("GetProfiles")  # passed through unchanged
    config = ET.fromstring(response.content).find(f".//{{{TT}}}PTZConfiguration")
    assert config.find(f"{{{TT}}}DefaultContinuousPanTiltVelocitySpace") is not None
    assert config.find(f"{{{TT}}}DefaultPTZSpeed/{{{TT}}}PanTilt").get("x") == "1"


async def test_forwarded_calls_close_the_connection_and_all_addresses_point_at_the_proxy(proxy):
    http, upstream, *_ = proxy
    response = await http.post("/onvif/device_service", content=frigate("GetCapabilities"))
    assert upstream.headers[-1]["connection"] == "close"
    assert b"10.0.0.9" not in response.content and b"192.0.2.33" not in response.content
    assert response.content.count(b"http://proxy.local:2200/onvif/") == 2


async def test_a_dropped_connection_becomes_a_soap_fault(proxy):
    http, upstream, *_ = proxy
    upstream.down = True
    response = await http.post("/onvif/device_service", content=frigate("GetDeviceInformation"))
    assert response.status_code == 500
    assert ET.fromstring(response.content).find(f".//{{{SOAP12}}}Fault") is not None


async def test_goto_preset_is_answered_locally_and_the_app_homes_the_camera(proxy):
    http, upstream, fake, camera, service, client = proxy
    unknown = await http.post("/onvif/ptz_service", content=frigate("GotoPreset", "<ns0:PresetToken>nope</ns0:PresetToken>"))
    assert unknown.status_code == 400 and b"NoToken" in unknown.content
    response = await http.post("/onvif/ptz_service", content=frigate("GotoPreset", "<ns0:PresetToken>vp1</ns0:PresetToken>"))
    assert response.status_code == 200 and b"GotoPresetResponse" in response.content
    assert upstream.calls == [] and service.started == []  # no saved view: no alignment, only the open-loop move
    for _ in range(50):
        if not client.moving and fake.moves():
            break
        await asyncio.sleep(0.02)
    assert set(fake.moves()) == {("1.00", "0.00")} and client.pose == pytest.approx([0.1, 0.0], abs=0.03)


# -- virtual presets through the web API -------------------------------------------------------------------
async def test_virtual_presets_can_be_saved_renamed_recalled_and_deleted():
    camera = gwell_camera(name="stairs")
    fake = FakeCamera()
    client = shared_client(camera, fake)
    tapo = Camera(name="tapo", adapter_type="onvif", onvif_host="10.0.0.5", proxy_port=2201)
    db = SessionLocal()
    db.add(tapo)
    db.commit()
    native = Preset(camera_id=tapo.id, token="1", name="Front")
    db.add(native)
    db.commit()
    db.close()
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as http:
            await http.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
            client.set_pose(0.3, -0.1)
            door = await http.post(f"/api/cameras/{camera.id}/presets", json={"name": " Door "})
            assert door.status_code == 201, door.text
            door = door.json()
            assert (door["token"], door["name"], door["kind"]) == ("vp1", "Door", "virtual")
            assert (await http.post(f"/api/cameras/{camera.id}/presets", json={"name": "Door"})).status_code == 409
            client.set_pose(0.0, 0.0)
            gate = (await http.post(f"/api/cameras/{camera.id}/presets", json={"name": "Gate"})).json()
            assert gate["token"] == "vp2"

            # Reloading from the camera (which has no presets) keeps the virtual ones.
            reloaded = (await http.post(f"/api/cameras/{camera.id}/discover")).json()
            assert sorted(p["name"] for p in reloaded["camera"]["presets"]) == ["Door", "Gate"]
            assert reloaded["camera"]["presets_mode"] == "virtual" and reloaded["warnings"] == []
            assert reloaded["camera"]["capabilities"]["relative_move"] is True

            renamed = await http.patch(f"/api/presets/{gate['id']}", json={"name": " Front gate "})
            assert renamed.json()["name"] == "Front gate"
            assert (await http.patch(f"/api/presets/{gate['id']}", json={"name": "Door"})).status_code == 409
            assert (await http.patch(f"/api/presets/{gate['id']}", json={"name": "   "})).status_code == 422

            fake.calls.clear()
            assert (await http.post(f"/api/presets/{door['id']}/goto")).json() == {"ok": True}
            assert client.pose == pytest.approx([0.3, -0.1], abs=0.03)
            assert fake.moves()[0] == ("1.00", "0.00") and fake.moves()[-1] == ("0.00", "-1.00")

            folder = get_settings().references_dir / camera.id / door["id"]
            folder.mkdir(parents=True)
            (folder / "leftover.jpg").write_bytes(b"x")
            left = (await http.delete(f"/api/presets/{door['id']}")).json()
            assert [p["name"] for p in left["presets"]] == ["Front gate"]
            assert not folder.exists()
            porch = (await http.post(f"/api/cameras/{camera.id}/presets", json={"name": "Porch"})).json()
            assert porch["token"] == "vp3"  # vp1 is not handed out again

            refused = await http.post(f"/api/cameras/{tapo.id}/presets", json={"name": "Mine"})
            assert refused.status_code == 400 and "keeps its own presets" in refused.json()["detail"]
            assert (await http.delete(f"/api/presets/{native.id}")).status_code == 400
    finally:
        registry.forget_client(camera.id)


async def test_connection_test_explains_where_presets_live(monkeypatch):
    async def discover(self):
        return "IPCProfilesToken0", Capabilities(relative_move=True, continuous_move=True), []

    async def snapshot(self):
        return np.zeros((4, 4, 3), np.uint8)

    monkeypatch.setattr(GwellCameraClient, "discover", discover)
    monkeypatch.setattr(GwellCameraClient, "snapshot", snapshot)  # nothing may reach the network
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as http:
        await http.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        result = (await http.post("/api/cameras/test", json={
            "adapter_type": "gwell_yoosee_a28b", "onvif_host": "10.0.0.9", "onvif_port": 5000,
            "onvif_username": "admin", "onvif_password": "secret", "snapshot_url": "http://go2rtc.local/frame.jpeg",
        })).json()
    assert result["onvif"]["message"] == "Connected. Presets for this camera are saved in this app."


def test_open_loop_presets_widen_the_alignment_search_range():
    camera = gwell_camera()
    preset_id = add_preset(camera.id, "vp1", "Door", (0.0, 0.0))
    db = SessionLocal()
    try:
        assert build_target(db.get(Preset, preset_id)).max_offset_fraction == 0.25
        tapo = Camera(name="tapo", adapter_type="onvif", onvif_host="10.0.0.5", proxy_port=2201)
        db.add(tapo)
        db.commit()
        db.add(Preset(camera_id=tapo.id, token="1", name="Front"))
        db.commit()
        assert build_target(tapo.presets[0]).max_offset_fraction == 0.15  # the Tapo keeps its own limit
    finally:
        db.close()


def test_driver_metadata():
    driver = DRIVERS["gwell_yoosee_a28b"]
    assert (driver.info.vendor, driver.info.model, driver.info.default_onvif_port) == ("Gwell (Yoosee)", "A28b", 5000)
    caps = driver.capabilities
    assert caps.presets == "virtual" and not caps.relative_move_native and not caps.stop_supported
    assert not caps.status_reliable and caps.motion_latency == 1.5


# -- migration --------------------------------------------------------------------------------------------
def test_migration_adds_new_columns_to_an_old_database_once(tmp_path):
    path = tmp_path / "old.db"
    with sqlite3.connect(path) as old:  # the tables as version 2.0.0 created them, without the new columns
        old.execute("CREATE TABLE cameras (id VARCHAR(36) PRIMARY KEY, name VARCHAR(100), onvif_host VARCHAR(255), "
                    "proxy_port INTEGER)")
        old.execute("CREATE TABLE presets (id VARCHAR(36) PRIMARY KEY, camera_id VARCHAR(36), token VARCHAR(255), "
                    "name VARCHAR(255), alignment_enabled BOOLEAN NOT NULL, last_status VARCHAR(40) NOT NULL)")
        old.execute("INSERT INTO cameras VALUES ('c1', 'Front', '10.0.0.5', 2000)")
        old.execute("INSERT INTO presets VALUES ('p1', 'c1', '1', 'Door', 1, 'never_run')")
    engine = create_engine(f"sqlite:///{path}")
    try:
        added = add_missing_columns(engine)
        assert {"presets.kind", "presets.pose_pan", "presets.pose_tilt", "cameras.pose_pan", "cameras.pose_tilt"} <= set(added)
        assert add_missing_columns(engine) == []  # idempotent
        columns = {c["name"] for c in inspect(engine).get_columns("presets")}
        assert {"kind", "pose_pan", "pose_tilt"} <= columns
        with engine.connect() as connection:
            row = connection.exec_driver_sql("SELECT kind, pose_pan FROM presets WHERE id = 'p1'").one()
            pose = connection.exec_driver_sql("SELECT pose_pan, pose_tilt FROM cameras").one()
        assert tuple(row) == ("native", None) and tuple(pose) == (0.0, 0.0)
    finally:
        engine.dispose()
