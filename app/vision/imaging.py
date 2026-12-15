"""Shared image helpers.

All matching runs on a downscaled *structure* image: normalised gradient magnitude. Edges of
fixed things (posts, paving, wall corners) survive the change from daylight to lamps to
infrared much better than raw brightness does, and sun/lamp shading gradients are suppressed.
"""

import cv2
import numpy as np

WORK_WIDTH = 960
GRID_COLS, GRID_ROWS = 16, 9


def work_scale(image: np.ndarray) -> float:
    return min(1.0, WORK_WIDTH / image.shape[1])


def to_grey(image: np.ndarray) -> np.ndarray:
    return image if image.ndim == 2 else cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)


def structure(image: np.ndarray) -> np.ndarray:
    """Downscale to work size and return a float32 lighting-robust edge map in [0, ~1]."""
    scale = work_scale(image)
    grey = to_grey(image)
    if scale < 1.0:
        grey = cv2.resize(grey, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    grey = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8)).apply(grey)
    grey = cv2.GaussianBlur(grey, (0, 0), 1.2).astype(np.float32)
    gx = cv2.Sobel(grey, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(grey, cv2.CV_32F, 0, 1, ksize=3)
    magnitude = cv2.magnitude(gx, gy)
    # Local contrast normalisation: dim infrared areas and bright daylight areas look alike.
    local = cv2.blur(magnitude, (31, 31)) + 8.0
    return np.sqrt(magnitude / local)


def cells_mask(shape: tuple[int, int], cells: list[int] | set[int]) -> np.ndarray:
    """float32 mask, 1 = use, 0 = ignored grid cell."""
    h, w = shape[:2]
    mask = np.ones((h, w), np.float32)
    for index in cells:
        row, col = divmod(int(index), GRID_COLS)
        if 0 <= row < GRID_ROWS:
            x1, x2 = col * w // GRID_COLS, (col + 1) * w // GRID_COLS
            y1, y2 = row * h // GRID_ROWS, (row + 1) * h // GRID_ROWS
            mask[y1:y2, x1:x2] = 0
    return mask


def cells_touching(rect: tuple[float, float, float, float], cells: list[int] | set[int]) -> float:
    """Fraction of a normalised rect (x, y, w, h) that lies in the given grid cells."""
    if not cells:
        return 0.0
    mask = cells_mask((GRID_ROWS * 20, GRID_COLS * 20), cells)
    x, y, w, h = rect
    H, W = mask.shape
    x1, y1 = int(x * W), int(y * H)
    x2, y2 = max(x1 + 1, int((x + w) * W)), max(y1 + 1, int((y + h) * H))
    region = mask[y1:y2, x1:x2]
    return float(1 - region.mean()) if region.size else 0.0


def peak_with_subpixel(response: np.ndarray) -> tuple[float, float, float]:
    """Best location of a matchTemplate response with quadratic sub-pixel refinement."""
    _, best, _, (px, py) = cv2.minMaxLoc(response)
    fx, fy = float(px), float(py)
    if 0 < px < response.shape[1] - 1:
        left, centre, right = response[py, px - 1], response[py, px], response[py, px + 1]
        denominator = left - 2 * centre + right
        if abs(denominator) > 1e-9:
            fx += float(np.clip(0.5 * (left - right) / denominator, -0.5, 0.5))
    if 0 < py < response.shape[0] - 1:
        up, centre, down = response[py - 1, px], response[py, px], response[py + 1, px]
        denominator = up - 2 * centre + down
        if abs(denominator) > 1e-9:
            fy += float(np.clip(0.5 * (up - down) / denominator, -0.5, 0.5))
    return fx, fy, float(best)


def second_peak(response: np.ndarray, px: float, py: float, radius: int) -> float:
    """Highest response outside a radius around the best peak (how ambiguous the match is)."""
    masked = response.copy()
    x, y = int(round(px)), int(round(py))
    masked[max(0, y - radius): y + radius + 1, max(0, x - radius): x + radius + 1] = -1
    return float(masked.max()) if masked.size else -1.0
