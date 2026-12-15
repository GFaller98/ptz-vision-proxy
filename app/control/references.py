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
from app.vision.lighting import STATE_IDS, describe, label_of, state_of, with_state
from app.vision.matcher import LandmarkBox, global_shift, load_reference

STABILITY_DELAY = 1.5
# Soft caps on saved views: more samples slow matching down and rarely help.
MAX_SAMPLES_PER_STATE = 4
MAX_SAMPLES_PER_PRESET = 12
# A user-placed landmark box (normalised) may not be smaller or larger than this.
MIN_LANDMARK_SIZE = 0.02
MAX_LANDMARK_SIZE = 0.6


class SampleLimitReached(ValueError):
    """Saving one more view would pass a soft cap."""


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
    client: CameraClient, delay: float | None = None, cancel: CancelToken | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Two frames a moment apart. The second one shows what moves on its own (leaves, water, noise)."""
    delay = STABILITY_DELAY if delay is None else delay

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
    state: str | None = None,
) -> Reference:
    """Store a view. `state` overrides the detected lighting state (stored as a manual choice)."""
    lighting = describe(frame)
    if state and state != lighting["state"]:
        lighting = with_state(lighting, state)
    state = lighting["state"]
    if status == "active":
        check_sample_limits(preset, state)
    has_master = master_of(preset) is not None
    reference = Reference(
        preset_id=preset.id, image_path="", width=int(frame.shape[1]), height=int(frame.shape[0]),
        label=label or default_label(preset, state), lighting=lighting, offset_x=float(offset[0]), offset_y=float(offset[1]),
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
                "confidence": round(match.measurement.confidence, 3), "method": f"matched “{match.ref.label}”",
                "reference_id": match.ref.id}
    master = master_of(preset)
    image, master_s = load_reference(master.image_path)
    scale = work_scale(image)
    dx, dy, ncc = global_shift(master_s, structure(cv2.resize(frame, (image.shape[1], image.shape[0]))))
    return {"ok": False, "dx": dx / scale, "dy": dy / scale, "confidence": round(max(ncc, 0), 3),
            "method": "rough whole-image guess", "reason": reason, "reference_id": master.id}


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
        replacement = next_master(preset)
        if replacement:
            rebase_master(db, preset, replacement)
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


# -- lighting states -------------------------------------------------------------------------------
def samples_in_state(preset: Preset, state: str, status: str = "active") -> list[Reference]:
    return [r for r in preset.references if r.status == status and state_of(r.lighting) == state]


def check_sample_limits(preset: Preset, state: str, adding: Reference | None = None) -> None:
    """Raise SampleLimitReached when one more active view in `state` would pass a soft cap."""
    active = [r for r in preset.references if r.status == "active" and r is not adding]
    if sum(1 for r in active if state_of(r.lighting) == state) >= MAX_SAMPLES_PER_STATE:
        raise SampleLimitReached(f"{label_of(state)} already has {MAX_SAMPLES_PER_STATE} views. "
                                 "Delete one before saving another.")
    if len(active) >= MAX_SAMPLES_PER_PRESET:
        raise SampleLimitReached(f"This preset already has {MAX_SAMPLES_PER_PRESET} saved views. "
                                 "Delete one before saving another.")


def default_label(preset: Preset, state: str) -> str:
    """The state's label, then "Daylight 2", "Daylight 3" when the name is taken."""
    taken = {r.label for r in preset.references}
    base = label_of(state)
    if base not in taken:
        return base
    number = 2
    while f"{base} {number}" in taken:
        number += 1
    return f"{base} {number}"


def next_master(preset: Preset) -> Reference | None:
    """The view that becomes the main one when the main view goes: daylight first, then lamps, then infrared,
    and the oldest within a state."""
    active = [r for r in preset.references if r.status == "active"]
    if not active:
        return None
    order = {state: index for index, state in enumerate(STATE_IDS)}

    def key(reference: Reference):
        created = reference.created_at.timestamp() if reference.created_at else 0.0
        return order.get(state_of(reference.lighting), len(order)), created

    return min(active, key=key)


def set_state(db: Session, reference: Reference, state: str) -> None:
    """Move a view to another lighting state (a manual choice)."""
    if state_of(reference.lighting) == state:
        return
    if reference.status == "active":
        check_sample_limits(reference.preset, state, adding=reference)
    reference.lighting = with_state(reference.lighting, state)
    db.commit()


# -- moving and resizing landmarks ------------------------------------------------------------------
def update_landmark_box(db: Session, landmark: Landmark, box: tuple[float, float, float, float]) -> Landmark:
    """Move or resize a landmark (normalised box in main-view space) and grade it again on the main view."""
    preset = landmark.preset
    master = master_of(preset)
    if not master:
        raise ValueError("save a reference view first")
    x, y, w, h = (float(v) for v in box)
    if w < MIN_LANDMARK_SIZE or h < MIN_LANDMARK_SIZE:
        raise ValueError("The box is too small. Make it at least 2% of the picture wide and high.")
    if w > MAX_LANDMARK_SIZE or h > MAX_LANDMARK_SIZE:
        raise ValueError("The box is too large. Landmarks work best as small, distinctive details.")
    if x < 0 or y < 0 or x + w > 1 + 1e-6 or y + h > 1 + 1e-6:
        raise ValueError("The box must stay inside the picture.")
    x, y = min(x, 1 - w), min(y, 1 - h)
    s, s_stable = _master_structures(master)
    graded = lm.grade_box(s, (x, y, w, h), overlay_cells(preset.camera), preset.ignore_cells or [], s_stable=s_stable)
    landmark.x, landmark.y, landmark.w, landmark.h = x, y, w, h
    landmark.badge, landmark.reason = graded.badge, graded.reason
    landmark.quality = {"base": {**graded.as_dict(), "x": x, "y": y, "w": w, "h": h}}
    db.commit()
    db.refresh(preset)
    revalidate_landmarks(db, preset)
    db.refresh(landmark)
    return landmark
