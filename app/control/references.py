"""Reference views and landmarks: saving, validating across lighting, re-basing on a new master."""

import asyncio
from pathlib import Path

import cv2
import numpy as np
from sqlalchemy.orm import Session

from app.camera.base import CameraClient
from app.camera.drivers import get_driver
from app.config import get_settings
from app.control.calibration import Calibration
from app.control.jobs import CancelToken
from app.control.settle import _small, camera_shift
from app.models import Camera, Landmark, Preset, Reference
from app.vision import landmarks as lm
from app.vision.imaging import structure, work_scale
from app.vision.lighting import describe
from app.vision.matcher import LandmarkBox, global_shift, load_reference

STABILITY_DELAY = 1.5


def stable_path(reference: Reference) -> Path:
    path = Path(reference.image_path)
    return path.with_name(path.stem + ".b" + path.suffix)


def master_of(preset: Preset) -> Reference | None:
    return next((r for r in preset.references if r.is_master and r.status == "active"), None)


def overlay_cells(camera: Camera) -> list[int]:
    cal = Calibration.from_dict(camera.calibration)
    return list(cal.overlay_cells) if cal else []


def ignored_cells(preset: Preset) -> list[int]:
    return sorted(set(preset.ignore_cells or []) | set(overlay_cells(preset.camera)))


async def capture_pair(
    client: CameraClient, delay: float = STABILITY_DELAY, cancel: CancelToken | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Two frames a moment apart. The second one shows what moves on its own (leaves, water, noise)."""

    async def wait(awaitable):  # interruptible when run inside a job
        return await cancel.wait(awaitable) if cancel else await awaitable

    first = await wait(client.snapshot())
    for _ in range(3):
        await wait(asyncio.sleep(delay))
        second = await wait(client.snapshot())
        if camera_shift(_small(first), _small(second)) < 0.5:
            return first, second
        first = second  # the camera was still moving; try again
    return first, second


def _write(path: Path, image: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if not cv2.imwrite(str(path), image, [cv2.IMWRITE_JPEG_QUALITY, 92]):
        raise RuntimeError(f"cannot write {path}")


def save_reference(
    db: Session,
    preset: Preset,
    frame: np.ndarray,
    stable: np.ndarray,
    offset: tuple[float, float] = (0.0, 0.0),
    status: str = "active",
    label: str | None = None,
) -> Reference:
    lighting = describe(frame)
    has_master = master_of(preset) is not None
    reference = Reference(
        preset_id=preset.id, image_path="", width=int(frame.shape[1]), height=int(frame.shape[0]),
        label=label or lighting["label"], lighting=lighting, offset_x=float(offset[0]), offset_y=float(offset[1]),
        is_master=status == "active" and not has_master, status=status,
    )
    if reference.is_master:
        reference.offset_x = reference.offset_y = 0.0
    db.add(reference)
    db.flush()
    path = get_settings().references_dir / preset.camera_id / preset.id / f"{reference.id}.jpg"
    reference.image_path = str(path)
    _write(path, frame)
    _write(stable_path(reference), stable)
    db.commit()
    db.refresh(preset)
    revalidate_landmarks(db, preset)
    return reference


def estimate_offset(preset: Preset, frame: np.ndarray) -> dict:
    """Where is the saved view inside this frame? Used when adding a reference for a new lighting."""
    from app.control.aligner import match_best  # local import: aligner imports nothing from here

    target = build_target(preset)
    if not target.refs:
        return {"ok": True, "dx": 0.0, "dy": 0.0, "confidence": 1.0, "method": "first reference"}
    match, reason = match_best(target, frame)
    if match:
        return {"ok": True, "dx": float(match.d[0]), "dy": float(match.d[1]),
                "confidence": round(match.measurement.confidence, 3), "method": f"matched “{match.ref.label}”"}
    master = master_of(preset)
    image, master_s = load_reference(master.image_path)
    scale = work_scale(image)
    dx, dy, ncc = global_shift(master_s, structure(cv2.resize(frame, (image.shape[1], image.shape[0]))))
    return {"ok": False, "dx": dx / scale, "dy": dy / scale, "confidence": round(max(ncc, 0), 3),
            "method": "rough whole-image guess", "reason": reason}


def build_target(preset: Preset):
    from app.control.aligner import AlignTarget, RefData

    camera = preset.camera
    refs = []
    for r in preset.references:
        if r.status != "active" or not Path(r.image_path).is_file():
            continue
        image, s = load_reference(r.image_path)
        refs.append(RefData(r.id, r.label, image, s, np.array([r.offset_x, r.offset_y]), r.lighting or {}, r.is_master))
    boxes = [LandmarkBox(lmk.id, lmk.x, lmk.y, lmk.w, lmk.h) for lmk in preset.landmarks if lmk.enabled and lmk.badge != "red"]
    # Drivers whose preset recall is open loop widen the search range and safety limit (see DriverCapabilities).
    max_offset = max(camera.max_offset_fraction, get_driver(camera.adapter_type).capabilities.min_offset_fraction)
    return AlignTarget(
        camera_id=camera.id, preset_id=preset.id, preset_token=preset.token, preset_name=preset.name,
        refs=refs, landmarks=boxes, ignore_cells=ignored_cells(preset),
        calibration=Calibration.from_dict(camera.calibration), tolerance_px=camera.tolerance_px,
        max_iterations=camera.max_iterations, max_offset_fraction=max_offset,
        step_gain=camera.step_gain, settle_min=camera.settle_min_seconds, settle_timeout=camera.settle_timeout_seconds,
    )


def _master_structures(master: Reference) -> tuple[np.ndarray, np.ndarray | None]:
    _, s = load_reference(master.image_path)
    second = stable_path(master)
    return s, (load_reference(str(second))[1] if second.is_file() else None)


def add_landmark(db: Session, preset: Preset, cx: float, cy: float) -> Landmark:
    master = master_of(preset)
    if not master:
        raise ValueError("save a reference view first")
    s, s_stable = _master_structures(master)
    candidate = lm.auto_region(s, cx, cy, overlay_cells(preset.camera), preset.ignore_cells or [], s_stable=s_stable)
    return _store_landmark(db, preset, candidate, "click")


def suggest_landmarks(db: Session, preset: Preset, count: int = 3) -> list[Landmark]:
    master = master_of(preset)
    if not master:
        raise ValueError("save a reference view first")
    s, s_stable = _master_structures(master)
    existing = [(m.x + m.w / 2, m.y + m.h / 2) for m in preset.landmarks]
    picks = lm.suggest(s, count, existing, overlay_cells(preset.camera), preset.ignore_cells or [], s_stable=s_stable)
    return [_store_landmark(db, preset, c, "suggested") for c in picks]


def _store_landmark(db: Session, preset: Preset, candidate: lm.Candidate, source: str) -> Landmark:
    landmark = Landmark(
        preset_id=preset.id, x=candidate.x, y=candidate.y, w=candidate.w, h=candidate.h,
        label=f"Landmark {len(preset.landmarks) + 1}", source=source, badge=candidate.badge, reason=candidate.reason,
        quality={"base": candidate.as_dict()},
    )
    db.add(landmark)
    db.commit()
    db.refresh(preset)
    revalidate_landmarks(db, preset)
    db.refresh(landmark)
    return landmark


def revalidate_landmarks(db: Session, preset: Preset) -> None:
    """Grade every landmark in every active lighting reference and set an overall badge."""
    master = master_of(preset)
    if not master:
        return
    master_image, master_s = load_reference(master.image_path)
    scale = work_scale(master_image)
    others = [r for r in preset.references if r.status == "active" and not r.is_master and Path(r.image_path).is_file()]
    for landmark in preset.landmarks:
        base = (landmark.quality or {}).get("base", {"badge": landmark.badge, "reason": landmark.reason})
        quality = {"base": base}
        failing = []
        box = LandmarkBox(landmark.id, landmark.x, landmark.y, landmark.w, landmark.h)
        for ref in others:
            _, ref_s = load_reference(ref.image_path)
            if ref_s.shape != master_s.shape:
                continue
            check = lm.check_in_reference(master_s, ref_s, box, (ref.offset_x * scale, ref.offset_y * scale))
            quality[ref.id] = {**check, "label": ref.label}
            if not check["ok"]:
                failing.append(ref.label)
        badge, reason = base["badge"], base["reason"]
        if failing and badge != "red":
            badge = "yellow"
            reason = "Not recognisable in: " + ", ".join(failing)
        landmark.quality, landmark.badge, landmark.reason = quality, badge, reason
    db.commit()


def delete_reference(db: Session, reference: Reference) -> None:
    preset = reference.preset
    was_master = reference.is_master
    for path in (Path(reference.image_path), stable_path(reference)):
        path.unlink(missing_ok=True)
    db.delete(reference)
    db.commit()
    db.refresh(preset)
    if was_master:
        remaining = [r for r in preset.references if r.status == "active"]
        if remaining:
            rebase_master(db, preset, remaining[0])
        else:
            for landmark in list(preset.landmarks):
                db.delete(landmark)
            db.commit()
    revalidate_landmarks(db, preset)


def rebase_master(db: Session, preset: Preset, new_master: Reference) -> None:
    """Make another reference the master; offsets and landmark positions follow it."""
    ox, oy = new_master.offset_x, new_master.offset_y
    for reference in preset.references:
        reference.offset_x -= ox
        reference.offset_y -= oy
        reference.is_master = reference.id == new_master.id
    for landmark in preset.landmarks:
        landmark.x += ox / new_master.width
        landmark.y += oy / new_master.height
    db.commit()
