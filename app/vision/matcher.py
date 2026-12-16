"""Measure how far the current view is shifted from a saved reference view.

Two independent estimates are combined:
  * global: phase correlation of the whole (masked) structure image,
  * landmarks: each user-confirmed object is searched for with normalised cross-correlation,
    and rejected when its best match is not clearly better than the second best
    (that is what catches repeating fence bars).
The result is only trusted when the landmarks agree with each other (and ideally the global).
"""

from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from app.vision.imaging import cells_mask, peak_with_subpixel, second_peak, structure, work_scale

MIN_SCORE = 0.45
MIN_UNIQUENESS = 0.06
AGREE_PX = 3.0  # work-resolution pixels
# Lens distortion makes landmarks in different parts of the picture move by different amounts, more so the
# further the view is off. Landmarks must agree within AGREE_PX plus this fraction of the estimated offset, so
# a large offset still gives a usable (coarse) estimate and small offsets are judged as strictly as before.
AGREE_FRACTION = 0.15


def agree_px(offset: float) -> float:
    """How far a landmark may be from the others and still agree, for an offset of this size (work pixels)."""
    return AGREE_PX + AGREE_FRACTION * offset
PEAK_RADIUS = 6


@dataclass(frozen=True)
class LandmarkBox:
    id: str
    x: float  # normalised to the image being searched *from* (the reference)
    y: float
    w: float
    h: float


@dataclass
class LandmarkHit:
    id: str
    dx: float  # full-resolution pixels
    dy: float
    score: float
    uniqueness: float
    ok: bool
    agrees: bool = False


@dataclass
class Measurement:
    ok: bool
    dx: float = 0.0  # full-resolution pixels; positive = scene content is right of / below the reference
    dy: float = 0.0
    confidence: float = 0.0
    method: str = ""
    reason: str = ""
    global_dx: float = 0.0
    global_dy: float = 0.0
    global_score: float = 0.0
    hits: list[LandmarkHit] = field(default_factory=list)

    def summary(self) -> dict:
        return {
            "ok": self.ok, "dx": round(self.dx, 2), "dy": round(self.dy, 2), "confidence": round(self.confidence, 3),
            "method": self.method, "reason": self.reason, "global_score": round(self.global_score, 3),
            "landmarks": [
                {"id": h.id, "dx": round(h.dx, 1), "dy": round(h.dy, 1), "score": round(h.score, 3),
                 "uniqueness": round(h.uniqueness, 3), "ok": h.ok, "agrees": h.agrees}
                for h in self.hits
            ],
        }


@lru_cache(maxsize=48)
def _load(path: str, mtime: float) -> tuple[np.ndarray, np.ndarray]:
    image = cv2.imread(path, cv2.IMREAD_COLOR)
    if image is None:
        raise RuntimeError(f"cannot read reference image {path}")
    return image, structure(image)


def load_reference(path: str) -> tuple[np.ndarray, np.ndarray]:
    """(image, structure) for a stored reference, cached until the file changes."""
    return _load(path, Path(path).stat().st_mtime)


def global_shift(ref_s: np.ndarray, cur_s: np.ndarray, mask: np.ndarray | None = None) -> tuple[float, float, float]:
    """Phase-correlation shift (work px) of cur relative to ref, verified with NCC. Returns (dx, dy, ncc)."""
    a, b = ref_s, cur_s
    if mask is not None:
        a, b = a * mask, b * mask
    window = cv2.createHanningWindow((a.shape[1], a.shape[0]), cv2.CV_32F)
    (dx, dy), _ = cv2.phaseCorrelate(a, b, window)
    return float(dx), float(dy), _verify(ref_s, cur_s, dx, dy, mask)


TRACKING_BLUR = 3.0  # work px


def tracking_score(ref_s: np.ndarray, cur_s: np.ndarray, dx: float, dy: float) -> float:
    """How well two frames agree after a big camera move, tolerant of wide-angle lens distortion.

    A pan of ~70 px on a Tapo lens shifts the picture's edges a few px differently from its centre,
    which drops the fine-edge correlation to ~0.3 although the shift was measured correctly. On
    smoothed edge maps the same pair scores ~0.65 while an unrelated view stays near 0.
    """
    smooth = [cv2.GaussianBlur(x, (0, 0), TRACKING_BLUR) for x in (ref_s, cur_s)]
    return _verify(smooth[0], smooth[1], dx, dy, None)


def _verify(ref_s: np.ndarray, cur_s: np.ndarray, dx: float, dy: float, mask: np.ndarray | None) -> float:
    """Correlation of ref with cur shifted back by (dx, dy) over the overlapping, unmasked area."""
    h, w = ref_s.shape
    back = np.float32([[1, 0, -dx], [0, 1, -dy]])
    aligned = cv2.warpAffine(cur_s, back, (w, h), flags=cv2.INTER_LINEAR, borderValue=0)
    valid = cv2.warpAffine(np.ones_like(cur_s), back, (w, h), flags=cv2.INTER_NEAREST, borderValue=0) > 0.5
    if mask is not None:
        valid &= mask > 0.5
    if valid.sum() < 500:
        return 0.0
    x, y = ref_s[valid], aligned[valid]
    x, y = x - x.mean(), y - y.mean()
    denominator = float(np.sqrt((x * x).sum() * (y * y).sum()))
    return float((x * y).sum() / denominator) if denominator > 0 else 0.0


def find_box(
    ref_s: np.ndarray, cur_s: np.ndarray, box: LandmarkBox, max_shift: int, centre: tuple[float, float] = (0, 0)
) -> tuple[float, float, float, float] | None:
    """Search for a reference box in the current structure image. Returns (dx, dy, score, uniqueness) in work px."""
    h, w = ref_s.shape
    # A saved view's offset can push a box past the frame edge. Clip it: a negative start would wrap
    # around as a Python index and leave an empty template, which OpenCV rejects.
    x1, y1 = max(0, int(box.x * w)), max(0, int(box.y * h))
    x2, y2 = min(w, int((box.x + box.w) * w)), min(h, int((box.y + box.h) * h))
    if x2 - x1 < 12 or y2 - y1 < 12:
        return None
    template = ref_s[y1:y2, x1:x2]
    cx, cy = int(round(centre[0])), int(round(centre[1]))
    sx1, sy1 = max(0, x1 + cx - max_shift), max(0, y1 + cy - max_shift)
    sx2, sy2 = min(w, x2 + cx + max_shift), min(h, y2 + cy + max_shift)
    window = cur_s[sy1:sy2, sx1:sx2]
    if window.shape[0] < template.shape[0] + 2 or window.shape[1] < template.shape[1] + 2:
        return None
    response = cv2.matchTemplate(window, template, cv2.TM_CCOEFF_NORMED)
    px, py, best = peak_with_subpixel(response)
    second = second_peak(response, px, py, PEAK_RADIUS)
    return sx1 + px - x1, sy1 + py - y1, best, best - max(second, 0.0)


def measure(
    reference: np.ndarray | tuple[np.ndarray, np.ndarray],
    current: np.ndarray,
    landmarks: list[LandmarkBox],
    ignore_cells: list[int] | set[int] = (),
    max_shift_fraction: float = 0.2,
    current_structure: np.ndarray | None = None,
) -> Measurement:
    ref_image, ref_s = reference if isinstance(reference, tuple) else (reference, structure(reference))
    if current.shape[:2] != ref_image.shape[:2]:
        current = cv2.resize(current, (ref_image.shape[1], ref_image.shape[0]), interpolation=cv2.INTER_AREA)
        current_structure = None
    cur_s = current_structure if current_structure is not None else structure(current)
    scale = work_scale(ref_image)
    mask = cells_mask(ref_s.shape, ignore_cells) if ignore_cells else None

    gdx, gdy, gscore = global_shift(ref_s, cur_s, mask)
    result = Measurement(ok=False, global_dx=gdx / scale, global_dy=gdy / scale, global_score=gscore)
    global_ok = gscore >= 0.35
    max_shift = int(max_shift_fraction * ref_s.shape[1])

    for box in landmarks:
        found = find_box(ref_s, cur_s, box, max_shift)
        if found is None:
            result.hits.append(LandmarkHit(box.id, 0, 0, 0, 0, False))
            continue
        dx, dy, score, uniqueness = found
        ok = score >= MIN_SCORE and uniqueness >= MIN_UNIQUENESS
        result.hits.append(LandmarkHit(box.id, dx / scale, dy / scale, score, uniqueness, ok))

    good = [h for h in result.hits if h.ok]
    if landmarks:
        if not good:
            result.reason = "none of the landmarks could be found reliably"
            return result
        med_x = float(np.median([h.dx for h in good])) * scale
        med_y = float(np.median([h.dy for h in good])) * scale
        agree = agree_px(float(np.hypot(med_x, med_y)))
        inliers = [h for h in good if np.hypot(h.dx * scale - med_x, h.dy * scale - med_y) <= agree]
        if not inliers:
            # An even split (two groups far apart) puts the median between them, so no landmark agrees with it.
            result.reason = "landmarks disagree about where the view is"
            result.confidence = 0.3
            return result
        for h in inliers:
            h.agrees = True
        weights = np.array([h.score for h in inliers])
        dx = float(np.average([h.dx for h in inliers], weights=weights))
        dy = float(np.average([h.dy for h in inliers], weights=weights))
        agrees_global = global_ok and np.hypot(gdx - dx * scale, gdy - dy * scale) <= agree
        outliers = len(good) - len(inliers)
        mean_score = float(weights.mean())
        confidence = 0.3 + 0.15 * min(len(inliers), 3) + 0.25 * (mean_score - MIN_SCORE) / (1 - MIN_SCORE)
        confidence += 0.1 if agrees_global else 0.0
        confidence -= 0.15 * outliers
        confidence = float(np.clip(confidence, 0, 1))
        if len(inliers) == 1 and not agrees_global:
            result.reason = "only one landmark found and the whole-image estimate disagrees"
            result.confidence = min(confidence, 0.4)
            return result
        if outliers > len(inliers):
            result.reason = "landmarks disagree about where the view is"
            result.confidence = min(confidence, 0.4)
            return result
        result.ok = confidence >= 0.5
        result.dx, result.dy, result.confidence = dx, dy, confidence
        result.method = f"{len(inliers)} landmark(s)" + (" + whole image" if agrees_global else "")
        if not result.ok:
            result.reason = "match confidence too low"
        return result

    # No landmarks: whole-image estimate only, with a lower confidence ceiling.
    result.dx, result.dy = gdx / scale, gdy / scale
    result.confidence = float(np.clip(gscore, 0, 0.65))
    result.ok = global_ok
    result.method = "whole image"
    if not result.ok:
        result.reason = "the view does not resemble this reference"
    return result
