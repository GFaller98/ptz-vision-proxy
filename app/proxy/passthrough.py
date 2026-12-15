"""Transparent ONVIF proxy for Frigate.

Frigate is pointed at this proxy (one port per camera) with the camera's own ONVIF credentials.
Every SOAP request is forwarded byte-for-byte to the real camera, and service addresses in the
answers are rewritten to point back at the proxy. Frigate therefore sees the camera exactly as
it is (profiles, presets, manual pan/tilt) – the proxy only steps in for:

  GotoPreset          forwarded, then the visual fine-alignment job starts
  ContinuousMove/Stop any manual control cancels a running correction immediately; optionally
                      a quick tap (Stop within tap_window_ms) becomes one fixed-size nudge
  RelativeMove/...    cancels a running correction, then forwarded
"""

import asyncio
import logging
import re
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field

import httpx
import numpy as np
import uvicorn
from fastapi import FastAPI, Request, Response
from sqlalchemy import select

from app.camera.registry import get_client
from app.control.calibration import Calibration
from app.control.jobs import JobBusy, JobManager
from app.control.motion import move_by
from app.control.service import AlignmentService
from app.core.credentials import CredentialService
from app.core.events import record_event
from app.database import SessionLocal
from app.models import Camera, Preset

logger = logging.getLogger(__name__)

SOAP12 = "http://www.w3.org/2003/05/soap-envelope"
TPTZ = "http://www.onvif.org/ver20/ptz/wsdl"
TDS = "http://www.onvif.org/ver10/device/wsdl"
TRT = "http://www.onvif.org/ver10/media/wsdl"
TT = "http://www.onvif.org/ver10/schema"
FORWARD_HEADERS = ("content-type", "soapaction", "authorization")
CANCELS_ALIGNMENT = {"ContinuousMove", "RelativeMove", "AbsoluteMove", "GotoHomePosition"}


@dataclass
class SoapRequest:
    operation: str
    body: bytes
    headers: dict
    path: str
    preset_token: str | None = None
    velocity: tuple[float, float] | None = None


def parse_soap(body: bytes, headers: dict, path: str) -> SoapRequest:
    root = ET.fromstring(body)
    soap_body = next(e for e in root.iter() if e.tag.rsplit("}", 1)[-1] == "Body")
    operation_element = next(iter(soap_body))
    operation = operation_element.tag.rsplit("}", 1)[-1]
    request = SoapRequest(operation, body, headers, path)
    for element in operation_element.iter():
        name = element.tag.rsplit("}", 1)[-1]
        if name == "PresetToken":
            request.preset_token = (element.text or "").strip()
        elif name == "PanTilt" and operation == "ContinuousMove":
            request.velocity = (float(element.attrib.get("x", 0) or 0), float(element.attrib.get("y", 0) or 0))
    return request


def soap_envelope(namespace: str, operation: str, children: list[ET.Element] | None = None) -> bytes:
    envelope = ET.Element(f"{{{SOAP12}}}Envelope")
    body = ET.SubElement(envelope, f"{{{SOAP12}}}Body")
    response = ET.SubElement(body, f"{{{namespace}}}{operation}Response")
    for child in children or []:
        response.append(child)
    return ET.tostring(envelope, encoding="utf-8", xml_declaration=True)


def rewrite_addresses(content: bytes, camera: Camera, proxy_base: str) -> bytes:
    """Point service addresses (XAddr) in camera answers back at the proxy."""
    pattern = rb"https?://" + re.escape(camera.onvif_host.encode()) + rb"(?::\d+)?"
    return re.sub(pattern, proxy_base.rstrip("/").encode(), content)


@dataclass
class PendingMove:
    request: SoapRequest
    camera_id: str
    started: float = field(default_factory=time.monotonic)
    forwarded: bool = False
    task: asyncio.Task | None = None


class ProxyManager:
    def __init__(self, service: AlignmentService, jobs: JobManager, credentials: CredentialService) -> None:
        self.service = service
        self.jobs = jobs
        self.credentials = credentials
        self.http = httpx.AsyncClient(timeout=15)
        self._servers: dict[str, uvicorn.Server] = {}
        self._tasks: dict[str, asyncio.Task] = {}
        self._pending: dict[str, PendingMove] = {}

    # -- server lifecycle -------------------------------------------------------------------
    def is_running(self, camera_id: str) -> bool:
        task = self._tasks.get(camera_id)
        return bool(task and not task.done())

    async def start_camera(self, camera_id: str) -> None:
        if self.is_running(camera_id):
            return
        db = SessionLocal()
        try:
            camera = db.get(Camera, camera_id)
            if not camera or not camera.enabled:
                return
            port = camera.proxy_port
        finally:
            db.close()
        server = uvicorn.Server(uvicorn.Config(create_proxy_app(camera_id, self), host="0.0.0.0", port=port,
                                               log_level="warning", lifespan="off"))
        task = asyncio.create_task(server.serve(), name=f"onvif-proxy-{port}")
        self._servers[camera_id], self._tasks[camera_id] = server, task
        await asyncio.sleep(0.1)  # let a port conflict surface
        if task.done():
            self._servers.pop(camera_id, None)
            self._tasks.pop(camera_id, None)
            exc = task.exception() if not task.cancelled() else None
            raise RuntimeError(f"cannot open proxy port {port}: {exc or 'port already in use?'}")
        logger.info("ONVIF proxy listening", extra={"event": {"camera_id": camera_id, "port": port}})

    async def stop_camera(self, camera_id: str) -> None:
        server, task = self._servers.pop(camera_id, None), self._tasks.pop(camera_id, None)
        if server:
            server.should_exit = True
        if task:
            try:
                await asyncio.wait_for(task, timeout=5)
            except (TimeoutError, asyncio.CancelledError):
                task.cancel()

    async def restart_camera(self, camera_id: str) -> None:
        await self.stop_camera(camera_id)
        await self.start_camera(camera_id)

    async def start_all(self) -> None:
        db = SessionLocal()
        try:
            ids = list(db.scalars(select(Camera.id).where(Camera.enabled.is_(True))))
        finally:
            db.close()
        for camera_id in ids:
            try:
                await self.start_camera(camera_id)
            except Exception:
                logger.exception("Could not start ONVIF proxy", extra={"event": {"camera_id": camera_id}})

    async def shutdown(self) -> None:
        for camera_id in list(self._servers):
            await self.stop_camera(camera_id)
        await self.http.aclose()

    # -- request handling -------------------------------------------------------------------
    async def handle(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        if request.operation in CANCELS_ALIGNMENT:
            await self.jobs.cancel(camera.id, "manual control from Frigate")
        if request.operation == "ContinuousMove":
            return await self._continuous_move(camera, request, proxy_base)
        if request.operation == "Stop":
            return await self._stop(camera, request, proxy_base)
        if request.operation == "GotoPreset":
            return await self._goto_preset(camera, request, proxy_base)
        return await self.forward(camera, request, proxy_base)

    async def forward(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        if camera.adapter_type == "simulation":
            return await self._simulate(camera, request)
        url = f"http://{camera.onvif_host}:{camera.onvif_port}/{request.path.lstrip('/')}"
        upstream = await self.http.post(url, content=request.body, headers=request.headers)
        content = upstream.content
        content_type = upstream.headers.get("content-type", "application/soap+xml; charset=utf-8")
        if "xml" in content_type:
            content = rewrite_addresses(content, camera, proxy_base)
        headers = {k: v for k, v in upstream.headers.items() if k.lower() == "www-authenticate"}
        return Response(content, status_code=upstream.status_code, media_type=content_type, headers=headers)

    async def _goto_preset(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        # Stop any correction first so it cannot move the camera after the new preset command.
        await self.jobs.cancel(camera.id, "Frigate requested another preset", wait=True, timeout=3.0)
        response = await self.forward(camera, request, proxy_base)
        if response.status_code != 200 or not request.preset_token:
            return response
        db = SessionLocal()
        try:
            preset = db.scalar(select(Preset).where(Preset.camera_id == camera.id, Preset.token == request.preset_token))
            ready = bool(preset and preset.alignment_enabled and any(r.status == "active" for r in preset.references))
            preset_id, name = (preset.id, preset.name) if preset else (None, request.preset_token)
        finally:
            db.close()
        if ready:
            try:
                await self.service.start_alignment(camera.id, preset_id, skip_goto=True, source="frigate")
            except JobBusy:
                logger.warning("Alignment already running; Frigate preset request not aligned")
        else:
            record_event(camera.id, "preset_passthrough", f"Frigate moved to “{name}” (no fine alignment set up for it)",
                         preset_id=preset_id)
        return response

    async def _continuous_move(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        previous = self._pending.pop(camera.id, None)
        if previous and previous.task and not previous.task.done():
            previous.task.cancel()
        if not camera.nudge_enabled or request.velocity is None or request.velocity == (0.0, 0.0):
            return await self.forward(camera, request, proxy_base)
        pending = PendingMove(request, camera.id)
        self._pending[camera.id] = pending
        pending.task = asyncio.create_task(self._release_hold(camera, pending, proxy_base))
        return Response(soap_envelope(TPTZ, "ContinuousMove"), media_type="application/soap+xml; charset=utf-8")

    async def _release_hold(self, camera: Camera, pending: PendingMove, proxy_base: str) -> None:
        """No Stop within the tap window: the button is being held, so start moving for real."""
        await asyncio.sleep(camera.tap_window_ms / 1000)
        if self._pending.get(camera.id) is pending:
            pending.forwarded = True
            await self.forward(camera, pending.request, proxy_base)

    async def _stop(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        pending = self._pending.pop(camera.id, None)
        if pending and not pending.forwarded:
            pending.task.cancel()
            await self.nudge(camera, pending.request.velocity)
            return Response(soap_envelope(TPTZ, "Stop"), media_type="application/soap+xml; charset=utf-8")
        if pending and pending.task:
            try:
                await pending.task  # make sure the camera got "start" before it gets "stop"
            except (asyncio.CancelledError, Exception):
                pass
        return await self.forward(camera, request, proxy_base)

    async def nudge(self, camera: Camera, velocity: tuple[float, float]) -> tuple[float, float]:
        """One consistent step in the direction of the tap, sized in image pixels via calibration."""
        cal = Calibration.from_dict(camera.calibration)
        units = []
        for axis, v in enumerate(velocity):
            if abs(v) < 1e-6:
                units.append(0.0)
                continue
            if cal:
                px_per_unit = float(np.linalg.norm(cal.J[:, axis]))
                amount = camera.nudge_px / px_per_unit
                amount = max(amount, cal.min_step[axis])
            else:
                amount = 0.01
            units.append(float(np.sign(v) * amount))
        client = get_client(camera, self.credentials)
        await move_by(client, units[0], units[1])
        return units[0], units[1]

    async def _simulate(self, camera: Camera, request: SoapRequest) -> Response:
        """Stand-in for a real camera's ONVIF service when the camera is simulated."""
        client = get_client(camera, self.credentials)
        children: list[ET.Element] = []
        namespace = TPTZ
        if request.operation == "GetPresets":
            _, _, presets = await client.discover()
            for p in presets:
                element = ET.Element(f"{{{TPTZ}}}Preset", token=p.token)
                ET.SubElement(element, f"{{{TT}}}Name").text = p.name
                children.append(element)
        elif request.operation == "GotoPreset":
            await client.goto_preset(request.preset_token or "")
        elif request.operation == "ContinuousMove" and request.velocity:
            await client.continuous_move(*request.velocity)
        elif request.operation == "Stop":
            await client.stop()
        elif request.operation == "GetStatus":
            status = ET.Element(f"{{{TPTZ}}}PTZStatus")
            ET.SubElement(ET.SubElement(status, f"{{{TT}}}MoveStatus"), f"{{{TT}}}PanTilt").text = "IDLE"
            children.append(status)
        elif request.operation in ("GetDeviceInformation", "GetCapabilities", "GetServices"):
            namespace = TDS
        elif request.operation in ("GetProfiles", "GetStreamUri"):
            namespace = TRT
        return Response(soap_envelope(namespace, request.operation, children), media_type="application/soap+xml; charset=utf-8")


def create_proxy_app(camera_id: str, manager: ProxyManager) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health")
    async def health() -> dict:
        return {"status": "ok"}

    @app.post("/{path:path}")
    async def soap(path: str, request: Request) -> Response:
        body = await request.body()
        headers = {k: v for k, v in request.headers.items() if k.lower() in FORWARD_HEADERS}
        try:
            parsed = parse_soap(body, headers, path)
        except Exception:
            return Response(b"malformed SOAP request", status_code=400)
        db = SessionLocal()
        try:
            camera = db.get(Camera, camera_id)
        finally:
            db.close()
        if not camera or not camera.enabled:
            return Response(b"camera disabled", status_code=503)
        try:
            return await manager.handle(camera, parsed, str(request.base_url))
        except httpx.HTTPError as exc:
            logger.warning("Camera unreachable through proxy", extra={"event": {"camera_id": camera_id, "error": str(exc)}})
            return Response(f"camera unreachable: {exc}".encode(), status_code=502)

    return app
