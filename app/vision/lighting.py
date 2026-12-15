"""Describe the lighting of a frame and sort it into one of three lighting states.

The states group saved views ("samples") of a preset:

- day: colour picture, bright (day mode in daylight);
- night_color: colour picture, dark (night with street or porch lamps, or the camera's white light);
- night_ir: greyscale picture, however bright (the camera's infrared mode).

The state is derived from the measured values, so views saved before states existed classify with no
migration. A user can override it; the override is stored in the view's lighting dict as ``state`` with
``state_source: "manual"``.
"""

import cv2
import numpy as np

STATES: tuple[tuple[str, str], ...] = (("day", "Daylight"), ("night_color", "Night (lamps)"), ("night_ir", "Night (infrared)"))
STATE_IDS: tuple[str, ...] = tuple(state for state, _ in STATES)
LABELS: dict[str, str] = dict(STATES)

INFRARED_SATURATION = 12.0  # mean HSV saturation below this: greyscale, so infrared
NIGHT_BRIGHTNESS = 95.0  # median HSV value below this: night
BORDERLINE_BRIGHTNESS = 10.0
BORDERLINE_SATURATION = 4.0
SAME_STATE_BRIGHTNESS = 25.0


def _state(infrared: bool, brightness: float) -> str:
    if infrared:
        return "night_ir"
    return "night_color" if brightness < NIGHT_BRIGHTNESS else "day"


def describe(image: np.ndarray) -> dict:
    small = cv2.resize(image, (320, 180), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    brightness = float(np.median(hsv[..., 2]))
    saturation = float(np.mean(hsv[..., 1]))
    infrared = saturation < INFRARED_SATURATION  # IR frames are greyscale, however bright they are
    state = _state(infrared, brightness)
    borderline = (abs(saturation - INFRARED_SATURATION) <= BORDERLINE_SATURATION
                  or (not infrared and abs(brightness - NIGHT_BRIGHTNESS) <= BORDERLINE_BRIGHTNESS))
    return {"brightness": round(brightness, 1), "saturation": round(saturation, 1), "infrared": infrared,
            "label": LABELS[state], "state": state, "borderline": bool(borderline)}


def state_of(lighting: dict | None) -> str:
    """The lighting state of a stored description. Old descriptions without ``state`` are derived."""
    lighting = lighting or {}
    state = lighting.get("state")
    if state in LABELS:
        return state
    if "infrared" not in lighting and "brightness" not in lighting:
        return "day"
    return _state(bool(lighting.get("infrared")), float(lighting.get("brightness", 255.0)))


def label_of(state: str) -> str:
    return LABELS.get(state, state)


def with_state(lighting: dict | None, state: str, source: str = "manual") -> dict:
    """A copy of a lighting description put in another state (a manual override keeps the measured values)."""
    return {**(lighting or {}), "state": state, "label": label_of(state), "state_source": source}


def similarity(a: dict, b: dict) -> float:
    """Rough 0..1 closeness of two lighting descriptions, used to try likely references first."""
    if not a or not b:
        return 0.0
    brightness_gap = abs(a.get("brightness", 0) - b.get("brightness", 0))
    if state_of(a) == state_of(b) and brightness_gap < SAME_STATE_BRIGHTNESS:
        return 1.0
    if a.get("infrared") != b.get("infrared"):
        return 0.1
    return float(max(0.0, 1 - brightness_gap / 120))
