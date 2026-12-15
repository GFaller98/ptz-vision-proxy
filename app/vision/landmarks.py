"""Click-to-map landmarks.

The user clicks once on a fixed object. We try a few box sizes around the click and keep the
smallest one that is clearly distinctive: its best match against its own surroundings must be
much better than any other spot within the search range. Repeating patterns (fence bars) fail
that test, so the box grows until it takes in something unique (a post, a mailbox).
"""

from dataclasses import dataclass

import cv2
import numpy as np

from app.vision.imaging import cells_touching, second_peak
from app.vision.matcher import PEAK_RADIUS, LandmarkBox, find_box

SIZES = (56, 80, 112, 160, 224)  # work-resolution pixels
GOOD_DISTINCT, OK_DISTINCT = 0.25, 0.12
GOOD_TEXTURE, OK_TEXTURE = 0.7, 0.5


@dataclass
class Candidate:
    x: float
    y: float
    w: float
    h: float
    badge: str
    reason: str
    distinctiveness: float
    texture: float
    stability: float = 1.0

    def as_dict(self) -> dict:
        return {
            "x": self.x, "y": self.y, "w": self.w, "h": self.h, "badge": self.badge, "reason": self.reason,
            "distinctiveness": round(self.distinctiveness, 3), "texture": round(self.texture, 3),
            "stability": round(self.stability, 3),
        }


def _rect(cx: float, cy: float, size: int, shape: tuple[int, int]) -> tuple[int, int, int, int]:
    h, w = shape
    width, height = min(size, w), min(int(size * 0.85), h)
    x1 = int(np.clip(cx * w - width / 2, 0, w - width))
    y1 = int(np.clip(cy * h - height / 2, 0, h - height))
    return x1, y1, width, height


def _score(s: np.ndarray, rect: tuple[int, int, int, int], max_shift: int, mean_structure: float) -> tuple[float, float]:
    x1, y1, width, height = rect
    template = s[y1:y1 + height, x1:x1 + width]
    texture = float(template.mean() / max(mean_structure, 1e-6))
    if float(template.std()) < 1e-4:
        return 0.0, texture
    h, w = s.shape
    sx1, sy1 = max(0, x1 - max_shift), max(0, y1 - max_shift)
    sx2, sy2 = min(w, x1 + width + max_shift), min(h, y1 + height + max_shift)
    response = cv2.matchTemplate(s[sy1:sy2, sx1:sx2], template, cv2.TM_CCOEFF_NORMED)
    distinct = 1.0 - max(0.0, second_peak(response, x1 - sx1, y1 - sy1, PEAK_RADIUS))
    return distinct, texture


def auto_region(
    s: np.ndarray,
    cx: float,
    cy: float,
    overlay_cells: list[int] = (),
    ignore_cells: list[int] = (),
    max_shift_fraction: float = 0.2,
    s_stable: np.ndarray | None = None,
) -> Candidate:
    """Pick and grade the best box around a click at normalised (cx, cy) on a structure image."""
    h, w = s.shape
    max_shift = int(max_shift_fraction * w)
    mean_structure = float(s.mean())
    scored = []
    for size in SIZES:
        rect = _rect(cx, cy, size, s.shape)
        distinct, texture = _score(s, rect, max_shift, mean_structure)
        scored.append((size, rect, distinct, texture))

    chosen = next(((sz, r, d, t) for sz, r, d, t in scored if d >= GOOD_DISTINCT and t >= GOOD_TEXTURE), None)
    if chosen:
        badge = "green"
        reason = "Distinctive fixed detail" if chosen[0] == SIZES[0] else "Repeating pattern nearby, so the area was enlarged to include more detail"
    else:
        chosen = max(scored, key=lambda item: item[2] * min(item[3], 1.2))
        _, _, distinct, texture = chosen
        if distinct >= OK_DISTINCT and texture >= OK_TEXTURE:
            badge, reason = "yellow", "Usable, but parts of it look similar to nearby areas"
        elif texture < OK_TEXTURE:
            badge, reason = "red", "Not enough detail here (flat area like sky, lawn or plain wall)"
        else:
            badge, reason = "red", "Looks the same as nearby areas (repeating pattern or straight lines only). Try a corner, sign or mailbox"
    size, (x1, y1, width, height), distinct, texture = chosen
    box = (x1 / w, y1 / h, width / w, height / h)
    return _final_checks(s, box, badge, reason, distinct, texture, overlay_cells, ignore_cells, s_stable)


def grade_box(
    s: np.ndarray,
    box: tuple[float, float, float, float],
    overlay_cells: list[int] = (),
    ignore_cells: list[int] = (),
    max_shift_fraction: float = 0.2,
    s_stable: np.ndarray | None = None,
) -> Candidate:
    """Grade a box the user placed (normalised x, y, w, h) with the same checks as a click, without resizing it."""
    h, w = s.shape
    x1 = int(np.clip(round(box[0] * w), 0, w - 2))
    y1 = int(np.clip(round(box[1] * h), 0, h - 2))
    width = int(np.clip(round(box[2] * w), 2, w - x1))
    height = int(np.clip(round(box[3] * h), 2, h - y1))
    distinct, texture = _score(s, (x1, y1, width, height), int(max_shift_fraction * w), float(s.mean()))
    if distinct >= GOOD_DISTINCT and texture >= GOOD_TEXTURE:
        badge, reason = "green", "Distinctive fixed detail"
    elif distinct >= OK_DISTINCT and texture >= OK_TEXTURE:
        badge, reason = "yellow", "Usable, but parts of it look similar to nearby areas"
    elif texture < OK_TEXTURE:
        badge, reason = "red", "Not enough detail here (flat area like sky, lawn or plain wall)"
    else:
        badge, reason = "red", "Looks the same as nearby areas (repeating pattern or straight lines only). Try a corner, sign or mailbox"
    return _final_checks(s, (x1 / w, y1 / h, width / w, height / h), badge, reason, distinct, texture,
                         overlay_cells, ignore_cells, s_stable)


def _final_checks(
    s: np.ndarray,
    box: tuple[float, float, float, float],
    badge: str,
    reason: str,
    distinct: float,
    texture: float,
    overlay_cells: list[int],
    ignore_cells: list[int],
    s_stable: np.ndarray | None,
) -> Candidate:
    """Checks that apply to any box: does it change on its own, is it the clock, is it in a dead zone."""
    stability = 1.0
    if s_stable is not None:
        found = find_box(s, s_stable, LandmarkBox("probe", *box), max_shift=4)
        stability = found[2] if found else 0.0
        if stability < 0.55:
            badge, reason = "red", "This area changes from moment to moment (leaves, water, moving shadows or image noise)"
        elif stability < 0.75 and badge == "green":
            badge, reason = "yellow", "Changes a little from moment to moment (leaves or shadows?)"

    if cells_touching(box, overlay_cells) > 0.15:
        badge, reason = "red", "This is the on-screen clock/text, which doesn't move with the camera"
    elif cells_touching(box, ignore_cells) > 0.5:
        badge, reason = "red", "This area is marked as ignored"
    return Candidate(*box, badge=badge, reason=reason, distinctiveness=distinct, texture=texture, stability=stability)


def suggest(
    s: np.ndarray,
    count: int = 3,
    existing: list[tuple[float, float]] = (),
    overlay_cells: list[int] = (),
    ignore_cells: list[int] = (),
    s_stable: np.ndarray | None = None,
) -> list[Candidate]:
    """Propose well-spread, distinctive landmarks."""
    pool = []
    for gy in np.linspace(0.15, 0.85, 6):
        for gx in np.linspace(0.1, 0.9, 10):
            candidate = auto_region(s, float(gx), float(gy), overlay_cells, ignore_cells, s_stable=s_stable)
            if candidate.badge == "green":
                pool.append(candidate)
    pool.sort(key=lambda c: c.distinctiveness * min(c.texture, 1.5), reverse=True)
    chosen: list[Candidate] = []
    centres = list(existing)
    for candidate in pool:
        centre = (candidate.x + candidate.w / 2, candidate.y + candidate.h / 2)
        if all(np.hypot(centre[0] - ex, centre[1] - ey) >= 0.22 for ex, ey in centres):
            chosen.append(candidate)
            centres.append(centre)
        if len(chosen) >= count:
            break
    return chosen


def check_in_reference(
    master_s: np.ndarray, other_s: np.ndarray, box: LandmarkBox, offset_work: tuple[float, float]
) -> dict:
    """Is a master-reference landmark recognisable in another lighting reference at its expected place?"""
    found = find_box(master_s, other_s, box, max_shift=24, centre=offset_work)
    if not found:
        return {"ok": False, "score": 0.0, "uniqueness": 0.0}
    dx, dy, score, uniqueness = found
    position_error = float(np.hypot(dx - offset_work[0], dy - offset_work[1]))
    ok = score >= 0.4 and uniqueness >= 0.05 and position_error <= 4
    return {"ok": bool(ok), "score": round(float(score), 3), "uniqueness": round(float(uniqueness), 3),
            "position_error": round(position_error, 2)}
