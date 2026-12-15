"""Describe the lighting of a frame. Only used for labels and ordering; matching decides the rest."""

import cv2
import numpy as np


def describe(image: np.ndarray) -> dict:
    small = cv2.resize(image, (320, 180), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    brightness = float(np.median(hsv[..., 2]))
    saturation = float(np.mean(hsv[..., 1]))
    infrared = saturation < 12  # IR frames are greyscale, however bright they are
    if infrared:
        label = "Night (infrared)"
    elif brightness < 95:
        label = "Night (lamps)"
    else:
        label = "Daylight"
    return {"brightness": round(brightness, 1), "saturation": round(saturation, 1), "infrared": infrared, "label": label}


def similarity(a: dict, b: dict) -> float:
    """Rough 0..1 closeness of two lighting descriptions, used to try likely references first."""
    if not a or not b:
        return 0.0
    if a.get("infrared") != b.get("infrared"):
        return 0.1
    return float(max(0.0, 1 - abs(a.get("brightness", 0) - b.get("brightness", 0)) / 120))
