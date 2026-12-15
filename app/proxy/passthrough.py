"""Transparent ONVIF proxy for Frigate.

Frigate is pointed at this proxy (one port per camera) with the camera's own ONVIF credentials.
Every SOAP request is forwarded byte-for-byte to the real camera, and service addresses in the
answers are rewritten to point back at the proxy. Frigate therefore sees the camera exactly as
it is (profiles, presets, manual pan/tilt) – the proxy only steps in for:

  GotoPreset          forwarded, then the visual fine-alignment job starts
  ContinuousMove/Stop any manual control cancels a running correction immediately; optionally
                      a quick tap (Stop within tap_window_ms) becomes one fixed-size nudge
  RelativeMove/...    cancels a running correction, then forwarded

A camera driver can change this through its proxy hooks (app/camera/drivers/base.py). The Tapo driver
uses none; the simulated camera answers every request itself; the Gwell driver answers most PTZ requests
itself and forwards only what the camera handles; the XiongMai driver refuses RelativeMove and AbsoluteMove,
which stall that camera, and forwards the rest.
"""

import asyncio
import logging
import time
from dataclasses import dataclass, field

import httpx
import numpy as np
import uvicorn
from fastapi import FastAPI, Request, Response
from sqlalchemy import select

from app.camera.base import CameraPresetInfo
from app.camera.drivers import get_driver
from app.camera.drivers.base import ProxyContext
from app.camera.onvif.soap import (
    SOAP12,  # noqa: F401  (SOAP12, TDS, TRT and TT used to live here; kept importable from this module)
    SOAP_MEDIA_TYPE,
    TDS,  # noqa: F401
    TPTZ,
    TRT,  # noqa: F401
    TT,  # noqa: F401
    SoapRequest,
    parse_soap,
    rewrite_addresses,
    soap_envelope,
)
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

FORWARD_HEADERS = ("content-type", "soapaction", "authorization")
CANCELS_ALIGNMENT = {"ContinuousMove", "RelativeMove", "AbsoluteMove", "GotoHomePosition"}
RECALL_ANSWER_WAIT = 2.0  # seconds a GotoPreset answer waits for a preset recall the proxy makes itself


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
        self._tasks_in_flight: set[asyncio.Task] = set()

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

    def _context(self, camera: Camera, proxy_base: str) -> ProxyContext:
        return ProxyContext(
            camera=camera, proxy_base=proxy_base, client=lambda: get_client(camera, self.credentials),
            forward=lambda request: self.forward(camera, request, proxy_base),
            presets=lambda: _stored_presets(camera.id),
        )

    async def forward(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        hooks = get_driver(camera.adapter_type).proxy
        ctx = self._context(camera, proxy_base)
        answered = await hooks.intercept(ctx, request)
        if answered is not None:
            return answered
        request = hooks.rewrite_request(ctx, request)
        url = f"http://{camera.onvif_host}:{camera.onvif_port}/{request.path.lstrip('/')}"
        try:
            upstream = await self.http.post(url, content=request.body, headers=request.headers)
        except httpx.HTTPError as exc:
            answered = hooks.upstream_error(ctx, request, exc)
            if answered is None:
                raise
            logger.warning("Camera did not answer through the proxy",
                           extra={"event": {"camera_id": camera.id, "operation": request.operation, "error": str(exc)}})
            return answered
        content = upstream.content
        content_type = upstream.headers.get("content-type", SOAP_MEDIA_TYPE)
        if "xml" in content_type:
            content = rewrite_addresses(content, camera.onvif_host, proxy_base)
            content = hooks.rewrite_response(ctx, request.operation, content)
        headers = {k: v for k, v in upstream.headers.items() if k.lower() == "www-authenticate"}
        return Response(content, status_code=upstream.status_code, media_type=content_type, headers=headers)

    async def _goto_preset(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        # Stop any correction first so it cannot move the camera after the new preset command.
        await self.jobs.cancel(camera.id, "Frigate requested another preset", wait=True, timeout=3.0)
        handled = await get_driver(camera.adapter_type).proxy.goto_preset(self._context(camera, proxy_base), request)
        if handled is None:
            response, camera_moved = await self.forward(camera, request, proxy_base), True
        else:
            response, camera_moved = handled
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
                await self.service.start_alignment(camera.id, preset_id, skip_goto=camera_moved, source="frigate")
                return response
            except JobBusy:
                logger.warning("Alignment already running; Frigate preset request not aligned")
        else:
            record_event(camera.id, "preset_passthrough", f"Frigate moved to “{name}” (no fine alignment set up for it)",
                         preset_id=preset_id)
        if not camera_moved:
            # The driver left the move to us and no alignment will make it, so recall the preset directly. A camera
            # without native presets gets there open loop, which can take several seconds: Frigate gets its answer
            # after at most RECALL_ANSWER_WAIT and the move goes on in the background.
            task = self._background(self._recall(camera, request.preset_token))
            await asyncio.wait([task], timeout=RECALL_ANSWER_WAIT)
        return response

    async def _recall(self, camera: Camera, token: str) -> None:
        try:
            await get_client(camera, self.credentials).goto_preset(token)
        except Exception as exc:
            logger.warning("Preset recall for Frigate failed", extra={"event": {"camera_id": camera.id, "error": str(exc)}})

    def _background(self, coroutine) -> asyncio.Task:
        task = asyncio.create_task(coroutine)
        self._tasks_in_flight.add(task)  # keep a reference until it is done
        task.add_done_callback(self._tasks_in_flight.discard)
        return task

    async def _continuous_move(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        previous = self._pending.pop(camera.id, None)
        if previous and previous.task and not previous.task.done():
            previous.task.cancel()
        if not camera.nudge_enabled or request.velocity is None or request.velocity == (0.0, 0.0):
            return await self._start_moving(camera, request, proxy_base)
        pending = PendingMove(request, camera.id)
        self._pending[camera.id] = pending
        pending.task = asyncio.create_task(self._release_hold(camera, pending, proxy_base))
        return Response(soap_envelope(TPTZ, "ContinuousMove"), media_type=SOAP_MEDIA_TYPE)

    async def _start_moving(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        handled = await get_driver(camera.adapter_type).proxy.continuous_move(self._context(camera, proxy_base), request)
        return handled if handled is not None else await self.forward(camera, request, proxy_base)

    async def _release_hold(self, camera: Camera, pending: PendingMove, proxy_base: str) -> None:
        """No Stop within the tap window: the button is being held, so start moving for real."""
        await asyncio.sleep(camera.tap_window_ms / 1000)
        if self._pending.get(camera.id) is pending:
            pending.forwarded = True
            await self._start_moving(camera, pending.request, proxy_base)

    async def _stop(self, camera: Camera, request: SoapRequest, proxy_base: str) -> Response:
        pending = self._pending.pop(camera.id, None)
        if pending and not pending.forwarded:
            pending.task.cancel()
            await self.nudge(camera, pending.request.velocity)
            return Response(soap_envelope(TPTZ, "Stop"), media_type=SOAP_MEDIA_TYPE)
        if pending and pending.task:
            try:
                await pending.task  # make sure the camera got "start" before it gets "stop"
            except (asyncio.CancelledError, Exception):
                pass
        handled = await get_driver(camera.adapter_type).proxy.stop(self._context(camera, proxy_base), request)
        return handled if handled is not None else await self.forward(camera, request, proxy_base)

    async def nudge(self, camera: Camera, velocity: tuple[float, float]) -> tuple[float, float]:
        """One consistent step in the direction of the tap, sized in image pixels via calibration."""
        cal = Calibration.from_dict(camera.calibration)
        fallback = get_driver(camera.adapter_type).capabilities.nudge_fallback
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
                amount = fallback
            units.append(float(np.sign(v) * amount))
        client = get_client(camera, self.credentials)
        await move_by(client, units[0], units[1])
        return units[0], units[1]


def _stored_presets(camera_id: str) -> list[CameraPresetInfo]:
    db = SessionLocal()
    try:
        presets = db.scalars(select(Preset).where(Preset.camera_id == camera_id).order_by(Preset.name))
        return [CameraPresetInfo(p.token, p.name) for p in presets]
    finally:
        db.close()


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
