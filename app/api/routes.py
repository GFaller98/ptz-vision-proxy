import asyncio
import base64
import datetime as dt
import json
import os
import shutil
import time
import uuid
from collections import OrderedDict
from pathlib import Path

import cv2
import numpy as np
import websockets
from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
from sqlalchemy import desc, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, object_session

from app import __version__
from app.api import schemas
from app.api import schemas_out as out
from app.camera import go2rtc, last_picture
from app.camera.drivers import DRIVERS, get_driver, resolve_driver_id
from app.camera.drivers.base import ConnectionSettings
from app.camera.drivers.simulation.client import SimulatorCameraClient
from app.camera.registry import forget_client, get_client
from app.config import get_settings
from app.control.aligner import match_best
from app.control.calibration import Calibration
from app.control.jobs import JobBusy
from app.control.motion import move_by
from app.control.references import (
    SampleLimitReached,
    add_landmark,
    build_target,
    capture_pair,
    check_sample_limits,
    delete_reference,
    estimate_offset,
    master_of,
    overlay_cells,
    rebase_master,
    revalidate_landmarks,
    samples_in_state,
    save_reference,
    set_state,
    stable_path,
    suggest_landmarks,
    update_landmark_box,
)
from app.core.events import record_event
from app.database import SessionLocal, get_db
from app.models import Camera, Event, Landmark, Preset, Reference
from app.runtime import alignment, credentials, jobs, proxies
from app.vision.lighting import STATE_IDS, STATES, describe, state_of

router = APIRouter(prefix="/api")


def require_admin(request: Request) -> None:
    if request.session.get("admin") != get_settings().admin_username:
        raise HTTPException(401, "Please sign in again")


admin = [Depends(require_admin)]
_JPEG: dict = {200: {"content": {"image/jpeg": {}}, "description": "A JPEG picture"}}

# Frames captured for "save this view" and "check" are kept briefly so the user confirms exactly what they saw.
_captures: dict[str, tuple[str, np.ndarray, np.ndarray, float]] = {}
# Frames from the background alignment readout live in their own pool, the last few per camera, so polling
# the dashboard never evicts a picture the user is about to save.
_alignment_captures: dict[str, OrderedDict[str, tuple[str, np.ndarray, np.ndarray, float]]] = {}
CAPTURE_TTL = 600
ALIGNMENT_CAPTURES_PER_CAMERA = 2


def _keep_capture(owner_id: str, frame: np.ndarray, stable: np.ndarray) -> str:
    now = time.time()
    for key in [k for k, v in _captures.items() if now - v[3] > CAPTURE_TTL]:
        _captures.pop(key, None)
    while len(_captures) >= 8:
        _captures.pop(next(iter(_captures)))
    capture_id = uuid.uuid4().hex
    _captures[capture_id] = (owner_id, frame, stable, now)
    return capture_id


def _keep_alignment_capture(camera_id: str, owner_id: str, frame: np.ndarray) -> str:
    now = time.time()
    for camera_pool in _alignment_captures.values():
        for key in [k for k, v in camera_pool.items() if now - v[3] > CAPTURE_TTL]:
            camera_pool.pop(key, None)
    pool = _alignment_captures.setdefault(camera_id, OrderedDict())
    while len(pool) >= ALIGNMENT_CAPTURES_PER_CAMERA:
        pool.popitem(last=False)
    capture_id = uuid.uuid4().hex
    pool[capture_id] = (owner_id, frame, frame, now)
    return capture_id


def _find_capture(capture_id: str) -> tuple[str, np.ndarray, np.ndarray, float] | None:
    item = _captures.get(capture_id)
    if item is None:
        item = next((pool[capture_id] for pool in _alignment_captures.values() if capture_id in pool), None)
    if item is not None and time.time() - item[3] > CAPTURE_TTL:
        return None
    return item


def iso(value: dt.datetime | None) -> str | None:
    """SQLite drops time zones; all stored times are UTC."""
    if value is None:
        return None
    return (value if value.tzinfo else value.replace(tzinfo=dt.UTC)).isoformat()


def iso_seconds(value: dt.datetime) -> float:
    """Unix seconds of a stored time (SQLite drops time zones; all stored times are UTC)."""
    return (value if value.tzinfo else value.replace(tzinfo=dt.UTC)).timestamp()


def _jpeg(frame: np.ndarray, width: int | None = None) -> Response:
    if width and frame.shape[1] > width:
        frame = cv2.resize(frame, (width, int(frame.shape[0] * width / frame.shape[1])), interpolation=cv2.INTER_AREA)
    ok, data = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 88])
    if not ok:
        raise HTTPException(500, "could not encode image")
    return Response(data.tobytes(), media_type="image/jpeg", headers={"Cache-Control": "no-store"})


def _preview_data_url(frame: np.ndarray, width: int = 320) -> str:
    """A small JPEG of the frame as a data URL, for the add-camera test step."""
    if frame.shape[1] > width:
        frame = cv2.resize(frame, (width, int(frame.shape[0] * width / frame.shape[1])), interpolation=cv2.INTER_AREA)
    ok, data = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 70])
    if not ok:
        return ""
    return "data:image/jpeg;base64," + base64.b64encode(data.tobytes()).decode("ascii")


# -- serialisers ---------------------------------------------------------------------------------
def preset_out(preset: Preset) -> dict:
    active = [r for r in preset.references if r.status == "active"]
    suggested = [r for r in preset.references if r.status == "suggested"]
    usable_landmarks = [m for m in preset.landmarks if m.enabled and m.badge != "red"]
    if not active:
        setup = "needs_reference"
    elif not usable_landmarks:
        setup = "needs_landmarks"
    else:
        setup = "ready"
    return {
        "id": preset.id, "camera_id": preset.camera_id, "token": preset.token, "name": preset.name, "kind": preset.kind,
        "alignment_enabled": preset.alignment_enabled, "setup": setup,
        "references": len(active), "suggested_references": len(suggested), "landmarks": len(usable_landmarks),
        "lighting_labels": sorted({r.label for r in active}),
        "last_status": preset.last_status, "last_result": preset.last_result or {},
        "last_run_at": iso(preset.last_run_at),
        "lighting_states": [state for state in STATE_IDS if any(state_of(r.lighting) == state for r in active)],
    }


def camera_out(camera: Camera, with_presets: bool = False) -> dict:
    cal = Calibration.from_dict(camera.calibration)
    job = jobs.current(camera.id)
    driver = get_driver(camera.adapter_type)
    data = {
        "id": camera.id, "name": camera.name, "enabled": camera.enabled, "adapter_type": camera.adapter_type,
        "driver": resolve_driver_id(camera.adapter_type), "driver_label": driver.info.label,
        "presets_mode": driver.capabilities.presets,
        "onvif_host": camera.onvif_host, "onvif_port": camera.onvif_port, "onvif_username": camera.onvif_username,
        "stream_url": credentials.redact_url(credentials.decrypt(camera.stream_url_enc)),
        "snapshot_url": credentials.redact_url(credentials.decrypt(camera.snapshot_url_enc)),
        "live_preview": go2rtc.live_source(credentials.decrypt(camera.snapshot_url_enc)) is not None,
        "proxy_port": camera.proxy_port, "proxy_running": proxies.is_running(camera.id),
        "capabilities": camera.capabilities or {},
        "calibration": {**cal.summary(), "calibrated_at": cal.calibrated_at} if cal else None,
        "settings": {
            "tolerance_px": camera.tolerance_px, "max_iterations": camera.max_iterations,
            "max_offset_fraction": camera.max_offset_fraction, "step_gain": camera.step_gain,
            "settle_min_seconds": camera.settle_min_seconds, "settle_timeout_seconds": camera.settle_timeout_seconds,
            "nudge_enabled": camera.nudge_enabled, "nudge_px": camera.nudge_px, "tap_window_ms": camera.tap_window_ms,
        },
        "job": job.as_dict() if job else None,
        "presets_total": len(camera.presets),
        "presets_ready": sum(1 for p in camera.presets if preset_out(p)["setup"] == "ready"),
    }
    if with_presets:
        data["presets"] = [preset_out(p) for p in sorted(camera.presets, key=lambda p: p.token)]
    return data


def reference_out(reference: Reference) -> dict:
    return {
        "id": reference.id, "label": reference.label, "lighting": reference.lighting or None, "status": reference.status,
        "is_master": reference.is_master, "offset": [round(reference.offset_x, 1), round(reference.offset_y, 1)],
        "width": reference.width, "height": reference.height, "use_count": reference.use_count,
        "last_used_at": iso(reference.last_used_at),
        "created_at": iso(reference.created_at), "image_url": f"/api/references/{reference.id}/image",
        "state": state_of(reference.lighting),
        "state_source": "manual" if (reference.lighting or {}).get("state_source") == "manual" else "detected",
    }


def landmark_out(landmark: Landmark) -> dict:
    per_reference = {k: v for k, v in (landmark.quality or {}).items() if k != "base"}
    return {
        "id": landmark.id, "label": landmark.label, "x": landmark.x, "y": landmark.y, "w": landmark.w, "h": landmark.h,
        "badge": landmark.badge, "reason": landmark.reason, "enabled": landmark.enabled, "source": landmark.source,
        "per_reference": per_reference,
    }


def preset_detail(preset: Preset) -> dict:
    master = master_of(preset)
    return {
        **preset_out(preset),
        "ignore_cells": preset.ignore_cells or [],
        "overlay_cells": overlay_cells(preset.camera),
        "frame": {"width": master.width, "height": master.height} if master else None,
        "reference_list": [reference_out(r) for r in preset.references],
        "landmark_list": [landmark_out(m) for m in preset.landmarks],
        "camera": {"id": preset.camera.id, "name": preset.camera.name, "calibrated": bool(preset.camera.calibration),
                   "tolerance_px": preset.camera.tolerance_px,
                   "live_preview": go2rtc.live_source(credentials.decrypt(preset.camera.snapshot_url_enc)) is not None},
        "lighting_slots": lighting_slots(preset),
    }


STATS_DAYS = 30
STATS_EVENTS = 200


def _median(values: list[float]) -> float | None:
    return round(float(np.median(values)), 3) if values else None


def _stats_part(runs: list[dict]) -> dict | None:
    if not runs:
        return None
    ok = [d for d in runs if d.get("status") in {"aligned", "improved"}]
    return {"runs": len(runs), "aligned_rate": round(len(ok) / len(runs), 3),
            "median_confidence": _median([float(d["confidence"]) for d in runs if d.get("confidence")])}


def _slot_stats(details: list[dict], state: str) -> dict | None:
    """How alignments went in one lighting state: overall, with its own sample and with a borrowed one."""
    runs = [d for d in details if d.get("lighting_state") == state]
    if not runs:
        return None
    own = [d for d in runs if d.get("reference_state") == state]
    borrowed = [d for d in runs if d.get("reference_state") and d.get("reference_state") != state]
    errors = [max(abs(float(v)) for v in d["offset_px"]) for d in runs
              if d.get("status") in {"aligned", "improved"} and d.get("offset_px")]
    overall = _stats_part(runs)
    return {**overall, "median_error_px": _median(errors), "own_sample_rate": round(len(own) / len(runs), 3),
            "own": _stats_part(own), "borrowed": _stats_part(borrowed)}


def _recent_align_details(preset: Preset) -> list[dict]:
    db = object_session(preset)
    if db is None:
        return []
    since = dt.datetime.now(dt.UTC).replace(tzinfo=None) - dt.timedelta(days=STATS_DAYS)
    query = (select(Event.details).where(Event.preset_id == preset.id, Event.kind.like("align_%"),
                                        Event.created_at >= since)
             .order_by(desc(Event.created_at)).limit(STATS_EVENTS))
    return [d for d in db.scalars(query) if isinstance(d, dict)]


def lighting_slots(preset: Preset) -> list[dict]:
    """The preset's saved views grouped by lighting state, with landmark health and alignment stats per state."""
    details = _recent_align_details(preset)
    enabled = [m for m in preset.landmarks if m.enabled]
    slots = []
    for state, label in STATES:
        active = samples_in_state(preset, state)
        suggested = samples_in_state(preset, state, "suggested")
        has_master = any(r.is_master for r in active)
        ok = 0
        for landmark in enabled:
            if landmark.badge == "red":
                continue
            quality = landmark.quality or {}
            if (has_master and quality.get("base", {}).get("badge", landmark.badge) != "red") or any(
                    quality.get(r.id, {}).get("ok") for r in active if not r.is_master):
                ok += 1
        slots.append({
            "state": state, "label": label, "active_ids": [r.id for r in active],
            "suggested_ids": [r.id for r in suggested], "has_master": has_master,
            "landmarks_ok": ok if active else 0, "landmarks_total": len(enabled),
            "stats": _slot_stats(details, state),
        })
    return slots


def _camera(db: Session, camera_id: str) -> Camera:
    camera = db.get(Camera, camera_id)
    if not camera:
        raise HTTPException(404, "Camera not found")
    return camera


def _preset(db: Session, preset_id: str) -> Preset:
    preset = db.get(Preset, preset_id)
    if not preset:
        raise HTTPException(404, "Preset not found")
    return preset


async def _sync_presets(db: Session, camera: Camera) -> list[str]:
    client = get_client(camera, credentials)
    profile, capabilities, found = await asyncio.wait_for(client.discover(), timeout=20)
    camera.profile_token, camera.capabilities = profile, capabilities.as_dict()
    existing = {p.token: p for p in camera.presets}
    for info in found:
        if info.token in existing:
            if existing[info.token].kind == "native":  # never touch a preset saved in this app
                existing[info.token].name = info.name
        else:
            db.add(Preset(camera_id=camera.id, token=info.token, name=info.name))
    db.commit()
    db.refresh(camera)
    warnings = []
    if not capabilities.relative_move:
        warnings.append("The camera does not advertise RelativeMove; corrections may not work.")
    if get_driver(camera.adapter_type).capabilities.presets == "virtual":
        if not camera.presets:
            warnings.append("This camera keeps no presets of its own. Point it with Frigate's PTZ controls, then use "
                            "“Save current view as preset” on the camera page.")
    elif not found:
        warnings.append("The camera has no presets yet. Create them in the camera's app, then press “Reload presets”.")
    return warnings


# -- health & camera CRUD ------------------------------------------------------------------------
@router.get("/health", response_model=out.HealthOut)
async def health() -> dict:
    # APP_VERSION is baked in by scripts/push-image-to-server.ps1; the deploy smoke test checks it.
    return {"status": "ok", "version": os.environ.get("APP_VERSION", "dev"), "app_version": __version__}


@router.get("/settings", response_model=out.SettingsOut, dependencies=admin)
async def ui_settings() -> dict:
    return {"simulation_enabled": get_settings().enable_simulation}


@router.get("/drivers", response_model=list[out.DriverOut], dependencies=admin)
async def list_drivers() -> list[dict]:
    simulation = get_settings().enable_simulation
    return [driver.as_dict() for driver in DRIVERS.values() if simulation or not driver.info.simulated]


@router.post("/cameras/test", response_model=out.TestConnectionOut, dependencies=admin)
async def test_connection(payload: schemas.CameraTestIn) -> dict:
    driver = get_driver(payload.adapter_type)
    if not driver.info.needs_connection:
        image = {"ok": True, "message": "Simulated image"}
        if payload.preview:
            frame = await driver.create_client("preview", ConnectionSettings(), persistent_stream=False).snapshot()
            image.update(width=int(frame.shape[1]), height=int(frame.shape[0]), preview=_preview_data_url(frame))
        return {"onvif": {"ok": True, "message": "Simulated camera"}, "image": image}
    connection = ConnectionSettings(payload.onvif_host, payload.onvif_port, payload.onvif_username, payload.onvif_password,
                                    payload.stream_url, payload.snapshot_url)
    client = driver.create_client("", connection, persistent_stream=False)
    result: dict = {}
    try:
        _, capabilities, presets = await asyncio.wait_for(client.discover(), timeout=20)
        found = ("Connected. Presets for this camera are saved in this app." if driver.capabilities.presets == "virtual"
                 else f"Connected. {len(presets)} preset(s) found.")
        result["onvif"] = {"ok": True, "message": found,
                           "presets": [p.name for p in presets], "capabilities": capabilities.as_dict()}
    except Exception as exc:
        result["onvif"] = {"ok": False, "message": f"Could not talk to the camera over ONVIF: {exc or type(exc).__name__}"}
    try:
        frame = await asyncio.wait_for(client.snapshot(), timeout=15)
        result["image"] = {"ok": True, "message": f"Got a {frame.shape[1]}×{frame.shape[0]} picture.",
                           "width": int(frame.shape[1]), "height": int(frame.shape[0])}
        if payload.preview:
            result["image"]["preview"] = _preview_data_url(frame)
    except Exception as exc:
        result["image"] = {"ok": False, "message": f"Could not get a picture: {exc or type(exc).__name__}"}
    return result


@router.get("/cameras", response_model=list[out.CameraOut], dependencies=admin)
async def list_cameras(db: Session = Depends(get_db)) -> list[dict]:
    return [camera_out(c, True) for c in db.scalars(select(Camera).order_by(Camera.name))]


@router.post("/cameras", response_model=out.CameraCreateOut, status_code=201, dependencies=admin)
async def create_camera(payload: schemas.CameraCreate, db: Session = Depends(get_db)) -> dict:
    if get_driver(payload.adapter_type).info.simulated and not get_settings().enable_simulation:
        raise HTTPException(400, "Simulation is disabled on this server")
    camera = Camera(
        name=payload.name.strip(), adapter_type=payload.adapter_type, onvif_host=payload.onvif_host.strip() or "simulator",
        onvif_port=payload.onvif_port, onvif_username=payload.onvif_username,
        onvif_password_enc=credentials.encrypt(payload.onvif_password) if payload.onvif_password else "",
        stream_url_enc=credentials.encrypt(payload.stream_url) if payload.stream_url else "",
        snapshot_url_enc=credentials.encrypt(payload.snapshot_url) if payload.snapshot_url else "",
        proxy_port=payload.proxy_port,
    )
    settle_min = payload.settle_min_seconds
    if settle_min is None:
        settle_min = get_driver(payload.adapter_type).capabilities.settle_min_seconds
    if settle_min is not None:  # otherwise the column default applies
        camera.settle_min_seconds = settle_min
    db.add(camera)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Another camera already uses that name or proxy port") from exc
    db.refresh(camera)
    warnings = []
    try:
        warnings += await _sync_presets(db, camera)
    except Exception as exc:
        warnings.append(f"Saved, but could not load presets yet: {exc}")
    try:
        await proxies.start_camera(camera.id)
    except RuntimeError as exc:
        warnings.append(f"Frigate proxy not started: {exc}. Pick another proxy port.")
    record_event(camera.id, "camera_added", f"Camera “{camera.name}” added")
    return {"camera": camera_out(camera, True), "warnings": warnings}


@router.get("/cameras/{camera_id}", response_model=out.CameraOut, dependencies=admin)
async def get_camera(camera_id: str, db: Session = Depends(get_db)) -> dict:
    return camera_out(_camera(db, camera_id), True)


@router.patch("/cameras/{camera_id}", response_model=out.CameraUpdateOut, dependencies=admin)
async def update_camera(camera_id: str, payload: schemas.CameraUpdate, db: Session = Depends(get_db)) -> dict:
    camera = _camera(db, camera_id)
    old_port, old_enabled = camera.proxy_port, camera.enabled
    fields = payload.model_dump(exclude_none=True)
    for secret, column in (("onvif_password", "onvif_password_enc"), ("stream_url", "stream_url_enc"),
                           ("snapshot_url", "snapshot_url_enc")):
        if secret in fields:
            value = fields.pop(secret)
            if secret == "onvif_password" and not value:
                continue
            setattr(camera, column, credentials.encrypt(value) if value else "")
    for key, value in fields.items():
        setattr(camera, key, value)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Another camera already uses that name or proxy port") from exc
    forget_client(camera.id)
    warnings = []
    if not camera.enabled:
        await proxies.stop_camera(camera.id)
    elif camera.proxy_port != old_port or not old_enabled or not proxies.is_running(camera.id):
        try:
            await proxies.restart_camera(camera.id)
        except RuntimeError as exc:
            warnings.append(str(exc))
    db.refresh(camera)
    return {"camera": camera_out(camera, True), "warnings": warnings}


@router.delete("/cameras/{camera_id}", status_code=204, dependencies=admin)
async def delete_camera(camera_id: str, db: Session = Depends(get_db)) -> Response:
    camera = _camera(db, camera_id)
    await jobs.cancel(camera.id, "camera deleted", wait=True)
    await proxies.stop_camera(camera.id)
    forget_client(camera.id)
    last_picture.forget(camera.id)
    shutil.rmtree(get_settings().references_dir / camera.id, ignore_errors=True)
    db.delete(camera)
    db.commit()
    return Response(status_code=204)


@router.post("/cameras/{camera_id}/discover", response_model=out.DiscoverOut, dependencies=admin)
async def discover(camera_id: str, db: Session = Depends(get_db)) -> dict:
    camera = _camera(db, camera_id)
    try:
        warnings = await _sync_presets(db, camera)
    except Exception as exc:
        raise HTTPException(502, f"Could not load presets from the camera: {exc}") from exc
    return {"camera": camera_out(camera, True), "warnings": warnings}


@router.get("/cameras/{camera_id}/snapshot", dependencies=admin, response_class=Response, responses=_JPEG)
async def snapshot(camera_id: str, w: int = 1280, db: Session = Depends(get_db)) -> Response:
    camera = _camera(db, camera_id)
    try:
        frame = await asyncio.wait_for(get_client(camera, credentials).snapshot(), timeout=15)
    except Exception as exc:
        raise HTTPException(502, f"Could not get a picture from the camera: {exc}") from exc
    await asyncio.to_thread(last_picture.remember, camera.id, frame)
    response = _jpeg(frame, w)
    lighting = describe(frame)
    response.headers.update({
        "X-Lighting-State": lighting["state"], "X-Lighting-Brightness": str(lighting["brightness"]),
        "X-Lighting-Saturation": str(lighting["saturation"]),
        "X-Lighting-Borderline": "true" if lighting["borderline"] else "false",
    })
    return response


def _saved_view_picture(camera: Camera) -> Reference | None:
    """The main saved view of the preset used most recently, for a camera with no live picture yet."""
    presets = sorted(camera.presets, key=lambda p: -(p.last_run_at.timestamp() if p.last_run_at else 0))
    return next((ref for preset in presets if (ref := master_of(preset)) is not None), None)


@router.get("/cameras/{camera_id}/snapshot/last", dependencies=admin, response_class=Response, responses=_JPEG)
async def last_snapshot(camera_id: str, w: int = 1280, db: Session = Depends(get_db)) -> Response:
    """The last live picture (or, before the first one, the preset's saved view). Never contacts the camera.

    X-Picture-Source is `last_live` or `saved_view`; X-Captured-At is when it was taken (Unix seconds).
    """
    camera = _camera(db, camera_id)
    kept = last_picture.recall(camera.id)
    if kept is not None:
        data, taken_at = kept
        source = "last_live"
    else:
        reference = _saved_view_picture(camera)
        try:
            data = Path(reference.image_path).read_bytes() if reference else None
        except OSError:
            data = None
        if data is None:
            raise HTTPException(404, "No picture of this camera yet")
        taken_at = iso_seconds(reference.created_at)
        source = "saved_view"
    frame = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        raise HTTPException(404, "No picture of this camera yet")
    response = _jpeg(frame, w)
    response.headers.update({"X-Picture-Source": source, "X-Captured-At": f"{taken_at:.3f}"})
    return response


LIVE_MAX_MESSAGE = 4 * 1024 * 1024  # an fMP4 segment of a substream is a few KB; keyframes stay well below this


def _same_origin(websocket: WebSocket) -> bool:
    """Browsers send Origin on every WebSocket; it must name this host, or another site is using our cookie."""
    origin = websocket.headers.get("origin")
    if origin is None:
        return True  # not a browser (scripts, tests); the session cookie still has to be valid
    host = websocket.headers.get("host", "")
    return origin.split("://", 1)[-1].rstrip("/") == host


@router.websocket("/cameras/{camera_id}/live")
async def live_video(websocket: WebSocket, camera_id: str) -> None:
    """Live video from go2rtc for Media Source Extensions, relayed as it is.

    The browser sends go2rtc's MSE request ({"type": "mse", "value": "<codecs>"}); go2rtc answers with the
    codec as text, then fragmented MP4 as binary messages. Only MSE requests go upstream. Close codes: 4401
    signed out, 4403 another origin, 4404 no such camera or no go2rtc snapshot URL, 4502 go2rtc unreachable.
    """
    await websocket.accept()
    if websocket.session.get("admin") != get_settings().admin_username:
        await websocket.close(4401, "Please sign in again")
        return
    if not _same_origin(websocket):
        await websocket.close(4403, "Wrong origin")
        return
    with SessionLocal() as db:
        camera = db.get(Camera, camera_id)
        source = go2rtc.live_source(credentials.decrypt(camera.snapshot_url_enc)) if camera else None
    if source is None:
        await websocket.close(4404, "No live video for this camera")
        return
    try:
        upstream = await websockets.connect(source, max_size=LIVE_MAX_MESSAGE, open_timeout=5)
    except (OSError, TimeoutError, websockets.WebSocketException):
        await websocket.close(4502, "go2rtc is not reachable")
        return

    async def to_go2rtc() -> None:
        while True:
            text = await websocket.receive_text()
            try:
                message = json.loads(text)
            except ValueError:
                continue
            if isinstance(message, dict) and message.get("type") == "mse" and isinstance(message.get("value"), str):
                await upstream.send(json.dumps({"type": "mse", "value": message["value"]}))

    async def to_browser() -> None:
        async for message in upstream:
            if isinstance(message, bytes):
                await websocket.send_bytes(message)
            else:
                await websocket.send_text(message)

    tasks = [asyncio.create_task(to_go2rtc()), asyncio.create_task(to_browser())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await upstream.close()
        try:
            await websocket.close()
        except (RuntimeError, WebSocketDisconnect):
            pass  # the browser already went away


@router.post("/cameras/{camera_id}/calibrate", response_model=out.JobOut, dependencies=admin)
async def start_calibration(camera_id: str, payload: schemas.CalibrateIn, db: Session = Depends(get_db)) -> dict:
    camera = _camera(db, camera_id)
    try:
        job = await alignment.start_calibration(camera.id, payload.preset_id)
    except JobBusy as exc:
        raise HTTPException(409, str(exc)) from exc
    return job.as_dict()


@router.post("/cameras/{camera_id}/apply-recommended-tolerance", response_model=out.CameraOut, dependencies=admin)
async def apply_tolerance(camera_id: str, db: Session = Depends(get_db)) -> dict:
    camera = _camera(db, camera_id)
    cal = Calibration.from_dict(camera.calibration)
    if not cal:
        raise HTTPException(400, "Calibrate the camera first")
    camera.tolerance_px = float(cal.recommended_tolerance_px)
    db.commit()
    return camera_out(camera, True)


@router.get("/cameras/{camera_id}/job", response_model=out.JobOut | None, dependencies=admin)
async def current_job(camera_id: str) -> dict | None:
    job = jobs.current(camera_id)
    return job.as_dict() if job else None


@router.post("/cameras/{camera_id}/cancel", response_model=out.CancelOut, dependencies=admin)
async def cancel_job(camera_id: str) -> dict:
    return {"cancelled": await jobs.cancel(camera_id, "stopped from the web page")}


@router.post("/cameras/{camera_id}/nudge", response_model=out.NudgeOut, dependencies=admin)
async def nudge(camera_id: str, payload: schemas.NudgeIn, db: Session = Depends(get_db)) -> dict:
    """Move the *view* left/right/up/down by roughly px pixels (exact direction needs calibration)."""
    camera = _camera(db, camera_id)
    if jobs.is_running(camera.id):
        raise HTTPException(409, "Wait for the running job to finish (or stop it) first")
    cal = Calibration.from_dict(camera.calibration)
    # Moving the view left makes the picture content slide right, and so on.
    content = {"left": (payload.px, 0), "right": (-payload.px, 0), "up": (0, payload.px), "down": (0, -payload.px)}[payload.direction]
    if cal:
        pan, tilt = np.linalg.solve(cal.J, np.array(content, dtype=float))
    else:
        capabilities = get_driver(camera.adapter_type).capabilities
        step = max(capabilities.nudge_fallback * payload.px / 40, capabilities.move_quantum)
        pan, tilt = {"left": (-step, 0), "right": (step, 0), "up": (0, step), "down": (0, -step)}[payload.direction]
    await move_by(get_client(camera, credentials), float(pan), float(tilt))
    return {"pan": float(pan), "tilt": float(tilt), "calibrated": bool(cal)}


def _simulator_state(db: Session, camera_id: str):
    camera = _camera(db, camera_id)
    if not get_driver(camera.adapter_type).info.simulated:
        raise HTTPException(400, "Only for simulated cameras")
    return SimulatorCameraClient.state_for(camera.id)


@router.get("/cameras/{camera_id}/simulate", response_model=out.SimulateOut, dependencies=admin)
async def simulator_state(camera_id: str, db: Session = Depends(get_db)) -> dict:
    state = _simulator_state(db, camera_id)
    return {"lighting": state.lighting, "inverted": state.inverted}


@router.post("/cameras/{camera_id}/simulate", response_model=out.SimulateOut, dependencies=admin)
async def simulate(camera_id: str, payload: schemas.SimulationIn, db: Session = Depends(get_db)) -> dict:
    state = _simulator_state(db, camera_id)
    if payload.lighting:
        state.lighting = payload.lighting
    if payload.inverted is not None:
        state.inverted = payload.inverted
    return {"lighting": state.lighting, "inverted": state.inverted}


@router.get("/cameras/{camera_id}/frigate-config", response_model=out.FrigateConfigOut, dependencies=admin)
async def frigate_config(camera_id: str, request: Request, db: Session = Depends(get_db)) -> dict:
    camera = _camera(db, camera_id)
    host = request.url.hostname or "THIS-SERVER-IP"
    name = "".join(ch if ch.isalnum() else "_" for ch in camera.name.lower()).strip("_") or "camera"
    yaml = (
        f"cameras:\n  {name}:\n    # keep your existing ffmpeg/detect settings\n    onvif:\n"
        f"      host: {host}            # this server, not the camera\n"
        f"      port: {camera.proxy_port}\n"
        f"      user: {camera.onvif_username or 'YOUR-CAMERA-USER'}       # the camera's own ONVIF account\n"
        f"      password: YOUR-CAMERA-PASSWORD\n"
    )
    return {"yaml": yaml}


# -- presets ---------------------------------------------------------------------------------------
@router.get("/presets/{preset_id}", response_model=out.PresetDetailOut, dependencies=admin)
async def get_preset(preset_id: str, db: Session = Depends(get_db)) -> dict:
    return preset_detail(_preset(db, preset_id))


@router.patch("/presets/{preset_id}", response_model=out.PresetDetailOut, dependencies=admin)
async def patch_preset(preset_id: str, payload: schemas.PresetPatch, db: Session = Depends(get_db)) -> dict:
    preset = _preset(db, preset_id)
    if payload.name is not None and preset.kind == "virtual":
        # Frigate lists these by name, so keep the same rules as when one is created.
        payload.name = payload.name.strip()
        if not payload.name:
            raise HTTPException(422, "Please give the preset a name")
        if any(p.name == payload.name and p.id != preset.id for p in preset.camera.presets):
            raise HTTPException(409, f"This camera already has a preset called “{payload.name}”")
    for key, value in payload.model_dump(exclude_none=True).items():
        setattr(preset, key, sorted(set(value)) if key == "ignore_cells" else value)
    db.commit()
    if payload.ignore_cells is not None:
        revalidate_landmarks(db, preset)
    db.refresh(preset)
    return preset_detail(preset)


def _virtual_only(camera: Camera) -> None:
    if get_driver(camera.adapter_type).capabilities.presets != "virtual":
        raise HTTPException(400, "This camera keeps its own presets. Create or delete them in the camera's app, "
                                 "then press “Reload presets”.")


def _next_virtual_token(camera: Camera) -> str:
    """vpN, one above the highest in use. A deleted preset's token is not handed out again while
    a higher one exists, so a token Frigate cached is less likely to point at another view."""
    numbers = [int(p.token[2:]) for p in camera.presets if p.token.startswith("vp") and p.token[2:].isdigit()]
    return f"vp{max(numbers, default=0) + 1}"


@router.post("/cameras/{camera_id}/presets", response_model=out.PresetDetailOut, status_code=201, dependencies=admin)
async def create_virtual_preset(camera_id: str, payload: schemas.VirtualPresetIn, db: Session = Depends(get_db)) -> dict:
    """Save where the camera points now as a preset, for cameras that keep no presets themselves."""
    camera = _camera(db, camera_id)
    _virtual_only(camera)
    if jobs.is_running(camera.id):
        raise HTTPException(409, "Wait for the running job to finish (or stop it) first")
    if any(p.name == payload.name for p in camera.presets):
        raise HTTPException(409, f"This camera already has a preset called “{payload.name}”")
    pan, tilt = getattr(get_client(camera, credentials), "pose", None) or (camera.pose_pan, camera.pose_tilt)
    preset = Preset(camera_id=camera.id, token=_next_virtual_token(camera), name=payload.name, kind="virtual",
                    pose_pan=float(pan), pose_tilt=float(tilt))
    db.add(preset)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()  # another request took the same token at the same moment
        raise HTTPException(409, "Another preset was saved at the same moment. Please try again.") from None
    db.refresh(preset)
    record_event(camera.id, "preset_created", f"Saved the current view as preset “{preset.name}”", preset_id=preset.id)
    return preset_detail(preset)


@router.delete("/presets/{preset_id}", response_model=out.CameraOut, dependencies=admin)
async def delete_virtual_preset(preset_id: str, db: Session = Depends(get_db)) -> dict:
    preset = _preset(db, preset_id)
    camera = preset.camera
    if preset.kind != "virtual":
        _virtual_only(camera)  # explains where native presets are managed
        raise HTTPException(400, "This preset comes from the camera; delete it in the camera's app")
    if jobs.is_running(camera.id):
        raise HTTPException(409, "Wait for the running job to finish (or stop it) first")
    for reference in preset.references:
        for path in (Path(reference.image_path), stable_path(reference)):
            path.unlink(missing_ok=True)
    shutil.rmtree(get_settings().references_dir / camera.id / preset.id, ignore_errors=True)
    name = preset.name
    db.delete(preset)
    db.commit()
    db.refresh(camera)
    record_event(camera.id, "preset_deleted", f"Deleted preset “{name}”")
    return camera_out(camera, True)


@router.post("/presets/{preset_id}/goto", response_model=out.OkOut, dependencies=admin)
async def goto_preset(preset_id: str, db: Session = Depends(get_db)) -> dict:
    preset = _preset(db, preset_id)
    if jobs.is_running(preset.camera_id):
        raise HTTPException(409, "Wait for the running job to finish (or stop it) first")
    await get_client(preset.camera, credentials).goto_preset(preset.token)
    return {"ok": True}


@router.post("/presets/{preset_id}/align", response_model=out.JobOut, dependencies=admin)
async def align_preset(preset_id: str, payload: schemas.AlignIn | None = None, db: Session = Depends(get_db)) -> dict:
    preset = _preset(db, preset_id)
    try:
        job = await alignment.start_alignment(preset.camera_id, preset.id, source="ui",
                                              skip_goto=bool(payload and payload.skip_goto))
    except JobBusy as exc:
        raise HTTPException(409, str(exc)) from exc
    return job.as_dict()


async def _measure(preset: Preset, frame: np.ndarray) -> dict | None:
    """Compare one frame with a preset's saved views. None when the preset has no saved view."""
    target = build_target(preset)
    if not target.refs:
        return None
    match, reasons = await asyncio.to_thread(match_best, target, frame)
    h, w = frame.shape[:2]
    result = {"ok": bool(match), "reason": reasons, "tolerance_px": preset.camera.tolerance_px,
              "preset_id": preset.id, "preset_name": preset.name, "lighting": describe(frame)}
    if match:
        hits = {hit.id: hit for hit in match.measurement.hits}
        dx, dy = float(match.d[0]), float(match.d[1])
        result.update({
            "dx": round(dx, 1), "dy": round(dy, 1), "distance": round(float(np.hypot(dx, dy)), 1),
            "within_tolerance": max(abs(dx), abs(dy)) <= preset.camera.tolerance_px,
            "too_far": max(abs(dx), abs(dy)) > preset.camera.max_offset_fraction * w,
            "confidence": round(match.measurement.confidence, 3), "reference": match.ref.label,
            "method": match.measurement.method, "reference_id": match.ref.id,
            "reference_state": state_of(match.ref.lighting),
            "landmarks": [
                {"id": m.id, "x": m.x + dx / w, "y": m.y + dy / h, "w": m.w, "h": m.h,
                 "found": bool(hits.get(m.id) and hits[m.id].ok and hits[m.id].agrees)}
                for m in preset.landmarks if m.id in hits
            ],
        })
    return result


@router.post("/presets/{preset_id}/check", response_model=out.CheckOut, dependencies=admin)
async def check_preset(preset_id: str, db: Session = Depends(get_db)) -> dict:
    """Measure the current view against the saved references without moving the camera."""
    preset = _preset(db, preset_id)
    frame = await get_client(preset.camera, credentials).snapshot()
    result = await _measure(preset, frame)
    if result is None:
        raise HTTPException(400, "Save a reference view first")
    return {**result, "capture_url": f"/api/captures/{_keep_capture(preset.id, frame, frame)}"}


def _last_called_preset_id(db: Session, camera_id: str) -> str | None:
    """The preset the camera was last sent to, as far as the activity log knows."""
    kinds = ("preset_passthrough", "align_cancelled", "align_failed")
    return db.scalar(
        select(Event.preset_id)
        .where(Event.camera_id == camera_id, Event.preset_id.is_not(None),
               (Event.kind.like("align_%")) | (Event.kind.in_(kinds)))
        .order_by(desc(Event.created_at)).limit(1)
    )


@router.get("/cameras/{camera_id}/alignment", response_model=out.AlignmentOut, dependencies=admin)
async def camera_alignment(camera_id: str, db: Session = Depends(get_db)) -> dict:
    """How far the live view is from the preset the camera is at, without moving it.

    The last-called preset is tried first; if its saved views don't match, the other set-up presets
    are tried, so a preset called from somewhere we don't hear about is still recognised.
    """
    camera = _camera(db, camera_id)
    if jobs.is_running(camera.id):
        return {"state": "busy", "message": "A job is moving the camera"}
    candidates = [p for p in camera.presets if any(r.status == "active" for r in p.references)]
    if not candidates:
        return {"state": "not_set_up", "message": "No preset has a saved view yet"}
    last_id = _last_called_preset_id(db, camera.id)
    candidates.sort(key=lambda p: (p.id != last_id, -(p.last_run_at.timestamp() if p.last_run_at else 0)))
    try:
        frame = await asyncio.wait_for(get_client(camera, credentials).snapshot(), timeout=15)
    except Exception as exc:
        raise HTTPException(502, f"Could not get a picture from the camera: {exc}") from exc
    await asyncio.to_thread(last_picture.remember, camera.id, frame)
    first_failure = None
    for preset in candidates:
        result = await _measure(preset, frame)
        if result is None:
            continue
        # A match against a preset other than the last-called one only counts if it is plausibly that view.
        if result["ok"] and (preset.id == last_id or not result["too_far"]):
            capture_url = f"/api/captures/{_keep_alignment_capture(camera.id, preset.id, frame)}"
            return {"state": "measured", **result, "capture_url": capture_url, "last_called": preset.id == last_id}
        if first_failure is None:
            first_failure = result
    capture_url = f"/api/captures/{_keep_alignment_capture(camera.id, candidates[0].id, frame)}"
    return {"state": "no_match", "message": "The view does not match any saved preset view",
            **(first_failure or {}), "ok": False, "capture_url": capture_url, "preset_id": candidates[0].id,
            "preset_name": candidates[0].name}


@router.post("/presets/{preset_id}/capture", response_model=out.CaptureOut, dependencies=admin)
async def capture_view(preset_id: str, db: Session = Depends(get_db)) -> dict:
    """Step 1 of saving a reference: take the picture and estimate where the saved view is in it."""
    preset = _preset(db, preset_id)
    if jobs.is_running(preset.camera_id):
        raise HTTPException(409, "Wait for the running job to finish first")
    try:
        frame, stable = await capture_pair(get_client(preset.camera, credentials))
    except Exception as exc:
        raise HTTPException(502, f"Could not get a picture from the camera: {exc}") from exc
    capture_id = _keep_capture(preset.id, frame, stable)
    lighting = describe(frame)
    estimate = await asyncio.to_thread(estimate_offset, preset, frame)
    slot = {"state": lighting["state"], "active": len(samples_in_state(preset, lighting["state"])),
            "suggested": len(samples_in_state(preset, lighting["state"], "suggested"))}
    return {"capture_id": capture_id, "capture_url": f"/api/captures/{capture_id}", "lighting": lighting,
            "width": int(frame.shape[1]), "height": int(frame.shape[0]), "estimate": estimate,
            "first": master_of(preset) is None, "slot": slot}


@router.get("/captures/{capture_id}", dependencies=admin, response_class=Response, responses=_JPEG)
async def capture_image(capture_id: str, w: int = 1920) -> Response:
    item = _find_capture(capture_id)
    if not item:
        raise HTTPException(404, "This picture has expired; take a new one")
    return _jpeg(item[1], w)


@router.post("/presets/{preset_id}/references", response_model=out.PresetDetailOut, dependencies=admin)
async def save_view(preset_id: str, payload: schemas.ReferenceSave, db: Session = Depends(get_db)) -> dict:
    preset = _preset(db, preset_id)
    item = _captures.get(payload.capture_id)
    if not item or item[0] != preset.id or time.time() - item[3] > CAPTURE_TTL:
        _captures.pop(payload.capture_id, None)
        raise HTTPException(404, "This picture has expired; take a new one")
    _, frame, stable, _ = item
    master = master_of(preset)
    if master and (frame.shape[1], frame.shape[0]) != (master.width, master.height):
        raise HTTPException(400, f"Picture size {frame.shape[1]}×{frame.shape[0]} differs from the first reference "
                                 f"({master.width}×{master.height}); use the same stream for all references")
    try:
        reference = save_reference(db, preset, frame, stable, (payload.offset_x, payload.offset_y),
                                   label=payload.label, state=payload.state)
    except SampleLimitReached as exc:
        raise HTTPException(409, str(exc)) from exc
    _captures.pop(payload.capture_id, None)
    if preset.kind == "virtual" and reference.is_master:
        # A virtual preset is where its master view was saved; alignment and homing aim there.
        pose = getattr(get_client(preset.camera, credentials), "pose", None)
        if pose is not None:
            preset.pose_pan, preset.pose_tilt = float(pose[0]), float(pose[1])
            db.commit()
    record_event(preset.camera_id, "reference_saved", f"{preset.name}: saved reference “{reference.label}”", preset_id=preset.id)
    db.refresh(preset)
    if reference.is_master and not preset.landmarks:
        suggest_landmarks(db, preset, 3)
        db.refresh(preset)
    return preset_detail(preset)


@router.get("/references/{reference_id}/image", dependencies=admin, response_class=Response, responses=_JPEG)
async def reference_image(reference_id: str, db: Session = Depends(get_db)) -> Response:
    reference = db.get(Reference, reference_id)
    if not reference or not Path(reference.image_path).is_file():
        raise HTTPException(404, "Image not found")
    return Response(Path(reference.image_path).read_bytes(), media_type="image/jpeg")


@router.patch("/references/{reference_id}", response_model=out.PresetDetailOut, dependencies=admin)
async def patch_reference(reference_id: str, payload: schemas.ReferencePatch, db: Session = Depends(get_db)) -> dict:
    reference = db.get(Reference, reference_id)
    if not reference:
        raise HTTPException(404, "Reference not found")
    preset = reference.preset
    if payload.label:
        reference.label = payload.label
    approving = (payload.status == "active" or payload.is_master) and reference.status != "active"
    try:
        if approving:
            # Check the target state before set_state commits, so a 409 leaves the sample untouched.
            check_sample_limits(preset, payload.state or state_of(reference.lighting), adding=reference)
        if payload.state and payload.state != state_of(reference.lighting):
            set_state(db, reference, payload.state)
        if approving:
            reference.status = "active"
            db.commit()
            if master_of(preset) is None:
                rebase_master(db, preset, reference)
            record_event(preset.camera_id, "reference_approved", f"{preset.name}: approved reference “{reference.label}”",
                         preset_id=preset.id)
    except SampleLimitReached as exc:
        db.rollback()
        raise HTTPException(409, str(exc)) from exc
    if payload.is_master and not reference.is_master:
        rebase_master(db, preset, reference)
        record_event(preset.camera_id, "reference_main", f"{preset.name}: “{reference.label}” is now the main view",
                     preset_id=preset.id)
    db.commit()
    db.refresh(preset)
    revalidate_landmarks(db, preset)
    return preset_detail(preset)


@router.delete("/references/{reference_id}", response_model=out.PresetDetailOut, dependencies=admin)
async def remove_reference(reference_id: str, db: Session = Depends(get_db)) -> dict:
    reference = db.get(Reference, reference_id)
    if not reference:
        raise HTTPException(404, "Reference not found")
    preset = reference.preset
    delete_reference(db, reference)
    db.refresh(preset)
    return preset_detail(preset)


# -- landmarks -------------------------------------------------------------------------------------
@router.post("/presets/{preset_id}/landmarks", response_model=out.LandmarkClickOut, dependencies=admin)
async def click_landmark(preset_id: str, payload: schemas.ClickIn, db: Session = Depends(get_db)) -> dict:
    preset = _preset(db, preset_id)
    try:
        landmark = add_landmark(db, preset, payload.x, payload.y)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    db.refresh(preset)
    return {"landmark": landmark_out(landmark), "preset": preset_detail(preset)}


@router.post("/presets/{preset_id}/landmarks/suggest", response_model=out.SuggestOut, dependencies=admin)
async def suggest(preset_id: str, db: Session = Depends(get_db)) -> dict:
    preset = _preset(db, preset_id)
    try:
        added = suggest_landmarks(db, preset, 3)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    db.refresh(preset)
    return {"added": len(added), "preset": preset_detail(preset)}


@router.patch("/landmarks/{landmark_id}", response_model=out.PresetDetailOut, dependencies=admin)
async def patch_landmark(landmark_id: str, payload: schemas.LandmarkPatch, db: Session = Depends(get_db)) -> dict:
    landmark = db.get(Landmark, landmark_id)
    if not landmark:
        raise HTTPException(404, "Landmark not found")
    geometry = (payload.x, payload.y, payload.w, payload.h)
    if any(v is not None for v in geometry):
        box = tuple(v if v is not None else current for v, current in
                    zip(geometry, (landmark.x, landmark.y, landmark.w, landmark.h), strict=True))
        try:
            update_landmark_box(db, landmark, box)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
    for key in ("label", "enabled"):
        value = getattr(payload, key)
        if value is not None:
            setattr(landmark, key, value)
    db.commit()
    preset = landmark.preset
    db.refresh(preset)
    return preset_detail(preset)


@router.delete("/landmarks/{landmark_id}", response_model=out.PresetDetailOut, dependencies=admin)
async def delete_landmark(landmark_id: str, db: Session = Depends(get_db)) -> dict:
    landmark = db.get(Landmark, landmark_id)
    if not landmark:
        raise HTTPException(404, "Landmark not found")
    preset = landmark.preset
    db.delete(landmark)
    db.commit()
    db.refresh(preset)
    return preset_detail(preset)


# -- activity --------------------------------------------------------------------------------------
@router.get("/events", response_model=list[out.EventOut], dependencies=admin)
async def events(camera_id: str | None = None, limit: int = 50, before: str | None = None,
                 db: Session = Depends(get_db)) -> list[dict]:
    """Newest first. `before` is the id of the last event already shown, to page further back."""
    query = select(Event).order_by(desc(Event.created_at), desc(Event.id)).limit(max(1, min(limit, 300)))
    if camera_id:
        query = query.where(Event.camera_id == camera_id)
    if before:
        cursor = db.get(Event, before)
        if not cursor:
            raise HTTPException(404, "Event not found")
        query = query.where((Event.created_at < cursor.created_at)
                            | ((Event.created_at == cursor.created_at) & (Event.id < cursor.id)))
    return [
        {"id": e.id, "camera_id": e.camera_id, "preset_id": e.preset_id, "kind": e.kind, "level": e.level,
         "message": e.message, "details": e.details, "created_at": iso(e.created_at)}
        for e in db.scalars(query)
    ]
