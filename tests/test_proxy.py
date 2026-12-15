import asyncio

import httpx
import pytest

from app.camera.simulator import SimulatorCameraClient
from app.control.jobs import JobManager
from app.core.credentials import CredentialService
from app.database import SessionLocal
from app.models import Camera, Preset, Reference
from app.proxy.passthrough import ProxyManager, create_proxy_app

SOAP = "http://www.w3.org/2003/05/soap-envelope"
CAPABILITIES_ANSWER = (
    f'<s:Envelope xmlns:s="{SOAP}"><s:Body><GetCapabilitiesResponse>'
    '<XAddr>http://10.0.0.5:2020/onvif/service</XAddr></GetCapabilitiesResponse></s:Body></s:Envelope>'
).encode()


def soap(operation: str, inner: str = "") -> bytes:
    return (f'<?xml version="1.0"?><s:Envelope xmlns:s="{SOAP}"><s:Header><Security>token</Security></s:Header>'
            f'<s:Body><x:{operation} xmlns:x="http://www.onvif.org/ver20/ptz/wsdl">{inner}</x:{operation}></s:Body></s:Envelope>').encode()


class FakeService:
    def __init__(self):
        self.started = []

    async def start_alignment(self, camera_id, preset_id, *, skip_goto=False, source="ui"):
        self.started.append((camera_id, preset_id, skip_goto, source))


def make_camera(adapter="onvif", **extra) -> tuple[str, str]:
    credentials = CredentialService()
    db = SessionLocal()
    camera = Camera(name=f"cam-{adapter}", adapter_type=adapter, onvif_host="10.0.0.5", onvif_port=2020,
                    onvif_username="u", onvif_password_enc=credentials.encrypt("p"), proxy_port=2100, **extra)
    db.add(camera)
    db.commit()
    preset = Preset(camera_id=camera.id, token="1", name="Front")
    db.add(preset)
    db.commit()
    db.add(Reference(preset_id=preset.id, image_path="/nonexistent.jpg", width=1280, height=720, label="Daylight",
                     is_master=True, status="active"))
    db.commit()
    ids = camera.id, preset.id
    db.close()
    return ids


def proxy_client(camera_id: str, manager: ProxyManager) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=create_proxy_app(camera_id, manager)),
                             base_url="http://proxy.local:2100")


async def test_requests_pass_through_unchanged_and_addresses_point_back_to_the_proxy():
    camera_id, preset_id = make_camera()
    seen = []

    def upstream(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, content=CAPABILITIES_ANSWER, headers={"content-type": "application/soap+xml"})

    service, jobs = FakeService(), JobManager()
    manager = ProxyManager(service, jobs, CredentialService())
    manager.http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    body = soap("GetCapabilities")
    async with proxy_client(camera_id, manager) as client:
        response = await client.post("/onvif/device_service", content=body,
                                     headers={"content-type": "application/soap+xml", "authorization": "Digest x"})
    assert response.status_code == 200
    assert seen[0].url == "http://10.0.0.5:2020/onvif/device_service"
    assert seen[0].content == body  # byte-for-byte, so Frigate's WS-Security signature stays valid
    assert seen[0].headers["authorization"] == "Digest x"
    assert b"http://proxy.local:2100/onvif/service" in response.content
    assert b"10.0.0.5" not in response.content


async def test_goto_preset_is_forwarded_then_fine_alignment_starts():
    camera_id, preset_id = make_camera()
    seen = []

    def upstream(request):
        seen.append(request)
        return httpx.Response(200, content=b"<ok/>", headers={"content-type": "application/soap+xml"})

    service = FakeService()
    manager = ProxyManager(service, JobManager(), CredentialService())
    manager.http = httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    async with proxy_client(camera_id, manager) as client:
        await client.post("/onvif/service", content=soap("GotoPreset", "<x:PresetToken>1</x:PresetToken>"))
    assert len(seen) == 1
    assert service.started == [(camera_id, preset_id, True, "frigate")]


async def test_manual_move_from_frigate_cancels_a_running_alignment():
    camera_id, _ = make_camera()
    jobs = JobManager()
    blocker = asyncio.Event()

    async def work(job):
        while not job.cancel_token.cancelled:
            await asyncio.sleep(0.01)
        blocker.set()
        job.cancel_token.check()

    job = await jobs.start(camera_id, "align", work)
    manager = ProxyManager(FakeService(), jobs, CredentialService())
    manager.http = httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, content=b"<ok/>")))
    async with proxy_client(camera_id, manager) as client:
        await client.post("/onvif/service", content=soap("ContinuousMove", '<x:Velocity><PanTilt x="0.5" y="0"/></x:Velocity>'))
    await asyncio.wait_for(blocker.wait(), 2)
    await asyncio.sleep(0.05)
    assert job.state == "cancelled"


@pytest.mark.parametrize("hold_seconds,expect_nudge", [(0.05, True), (0.5, False)])
async def test_tap_becomes_one_consistent_nudge_but_hold_moves_normally(hold_seconds, expect_nudge):
    camera_id, _ = make_camera("simulation", nudge_enabled=True, tap_window_ms=200, nudge_px=40)
    SimulatorCameraClient.reset(camera_id)
    manager = ProxyManager(FakeService(), JobManager(), CredentialService())
    async with proxy_client(camera_id, manager) as client:
        await client.post("/onvif/service", content=soap("ContinuousMove", '<x:Velocity><PanTilt x="-0.6" y="0"/></x:Velocity>'))
        await asyncio.sleep(hold_seconds)
        await client.post("/onvif/service", content=soap("Stop"))
    moves = [m[0] for m in SimulatorCameraClient.state_for(camera_id).moves]
    if expect_nudge:
        assert moves == ["relative"]
        _, pan, tilt = SimulatorCameraClient.state_for(camera_id).moves[0]
        assert pan == pytest.approx(-0.01) and tilt == 0.0  # uncalibrated default size, direction kept
    else:
        assert moves == ["continuous", "stop"]
