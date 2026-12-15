"""Measure how this particular camera really moves.

First it times how long a move takes to show in the pictures (the motion latency). The camera's own
delay is only part of it: a restream or a re-encoder in the picture path adds seconds. Every later wait
for a still picture needs that time, or it may take a frame from before the move.

Nothing is assumed: not the direction (assuming it diverges on an upside-down Tapo),
not the size of a step, not the motors' consistency, not the gear slack. For each axis:

  take up slack   small + moves until two in a row shift the picture alike (gears engaged); then
                  grow the move (always +) until it shifts the picture ~1.5–9 % of its width. Big
                  jumps are avoided: past ~10 % of the width a repeating fence can fool the
                  shift measurement (seen on a real Tapo, whose pan is ~4400 px per unit)
  + + +           same-direction moves: the image-per-unit response (Jacobian column) and its spread
  − − − …         reverse and keep stepping until the picture moves at the full rate again:
                  the motor travel that moved nothing is the gear slack (a Tapo's tilt swallows
                  ~0.065 units, more than a whole test move, so it cannot be read from one reversal)
  − − then tiny   more full moves (other direction's response), then ever smaller steps: the
                  smallest move that still does something
  return          one move back to the start

A driver can state a minimum gear slack per axis (DriverCapabilities.min_backlash). The slack used is the
larger of that and the measured one: on a camera that swings after a move, one reversal can hide it.
"""

import datetime as dt
import logging
import math
import time
from dataclasses import asdict, dataclass, field

import cv2
import numpy as np

from app.camera.base import CameraClient
from app.control import settle
from app.control.jobs import Job
from app.control.motion import move_by
from app.control.settle import DEFAULT_MOTION_LATENCY, seconds_until_motion, wait_until_still
from app.vision.imaging import GRID_COLS, GRID_ROWS, structure, work_scale
from app.vision.matcher import global_shift, tracking_score

FIRST_PROBE = 0.02
MAX_SEARCH_MOVES = 14
MAX_PROBE = 0.16
MAX_REVERSAL = 0.4  # give up if the picture has not moved after this much reversed travel
TRACKING_MIN = 0.25
LATENCY_MOVE = 0.04  # pan move used to time the latency; large enough to see on every supported camera
LATENCY_TIMEOUT = 12.0  # seconds to wait for that move to show before giving up on measuring
LATENCY_FACTOR = 1.2  # the delay varies from move to move (4.4 to 4.6 s seen through a restream)
LATENCY_POLLS = 3  # plus a few polling intervals: the measurement is only as fine as the polling

logger = logging.getLogger(__name__)


class CalibrationError(RuntimeError):
    pass


@dataclass
class Calibration:
    jacobian: list[list[float]]  # image px (full res) per ONVIF unit: [[dx/dpan, dx/dtilt], [dy/dpan, dy/dtilt]]
    backlash: list[float]  # units lost on direction reversal, per axis
    min_step: list[float]  # smallest reliable move, per axis (units)
    repeatability_px: list[float]  # spread of identical moves, per axis
    expected_precision_px: float
    overlay_cells: list[int]
    probe: list[float]
    frame_width: int
    frame_height: int
    calibrated_at: str
    min_command: float = 0.0  # smallest move the camera accepts (0 = no limit seen); smaller ones go in two steps
    # Seconds to wait for a move to show before a still picture counts (measured value plus margin).
    # None: not measured, the driver's value applies.
    motion_latency: float | None = None
    # The driver's minimum gear slack per axis (units), already applied to backlash. Alignment keeps the slack it
    # re-measures at or above it.
    backlash_floor: list[float] = field(default_factory=lambda: [0.0, 0.0])

    @property
    def J(self) -> np.ndarray:
        return np.array(self.jacobian, dtype=float)

    @property
    def pan_inverted(self) -> bool:
        return self.jacobian[0][0] > 0  # upright camera: pan right moves the picture left

    @property
    def tilt_inverted(self) -> bool:
        return self.jacobian[1][1] < 0  # upright camera: tilt up moves the picture down

    @property
    def recommended_tolerance_px(self) -> int:
        return max(3, math.ceil(self.expected_precision_px * 1.5))

    def to_dict(self) -> dict:
        data = asdict(self)
        data["summary"] = self.summary()
        return data

    @classmethod
    def from_dict(cls, data: dict | None) -> "Calibration | None":
        if not data or "jacobian" not in data:
            return None
        fields = {k: data[k] for k in cls.__dataclass_fields__ if k in data}
        return cls(**fields)

    def summary(self) -> dict:
        px_per_unit = [float(np.linalg.norm(self.J[:, i])) for i in range(2)]
        mounting = "upside-down" if self.pan_inverted and self.tilt_inverted else (
            "upright" if not self.pan_inverted and not self.tilt_inverted else "mixed")
        directions = (f"pan {'reversed' if self.pan_inverted else 'normal'}, "
                      f"tilt {'reversed' if self.tilt_inverted else 'normal'}")
        return {
            "mounting": mounting,
            # A Tapo mounted upside down with its image flipped can show this mix; it is measured, so it is handled.
            "directions": f"{mounting} mounting" if mounting != "mixed" else directions,
            "pan_px_per_unit": round(px_per_unit[0], 1),
            "tilt_px_per_unit": round(px_per_unit[1], 1),
            "backlash_px": [round(self.backlash[i] * px_per_unit[i], 1) for i in range(2)],
            "backlash_floor_px": [round(self.backlash_floor[i] * px_per_unit[i], 1) for i in range(2)],
            "min_step_px": [round(self.min_step[i] * px_per_unit[i], 1) for i in range(2)],
            "repeatability_px": [round(v, 1) for v in self.repeatability_px],
            "expected_precision_px": round(self.expected_precision_px, 1),
            "recommended_tolerance_px": self.recommended_tolerance_px,
            "overlay_cells": len(self.overlay_cells),
            "min_command_px": [round(self.min_command * px_per_unit[i], 1) for i in range(2)],
            "motion_latency_s": round(self.motion_latency, 2) if self.motion_latency is not None else None,
        }


def _static_cells(a: np.ndarray, b: np.ndarray, dx: float, dy: float) -> tuple[np.ndarray, np.ndarray]:
    """Cells containing content that stayed put although the camera moved (on-screen clock/text).

    For each cell we compare how well b matches a *in place* with how well it matches a after
    undoing the camera's movement. Overlay text matches in place; scenery matches when shifted.
    """
    h, w = a.shape
    back = np.float32([[1, 0, -dx], [0, 1, -dy]])
    b_aligned = cv2.warpAffine(b, back, (w, h), flags=cv2.INTER_LINEAR, borderValue=0)
    static = np.zeros(GRID_ROWS * GRID_COLS, bool)
    eligible = np.zeros(GRID_ROWS * GRID_COLS, bool)
    for row in range(GRID_ROWS):
        for col in range(GRID_COLS):
            y1, y2 = row * h // GRID_ROWS, (row + 1) * h // GRID_ROWS
            x1, x2 = col * w // GRID_COLS, (col + 1) * w // GRID_COLS
            pa = a[y1:y2, x1:x2] - a[y1:y2, x1:x2].mean()
            pb = b[y1:y2, x1:x2] - b[y1:y2, x1:x2].mean()
            pm = b_aligned[y1:y2, x1:x2] - b_aligned[y1:y2, x1:x2].mean()
            if pa.std() < 0.05 or pb.std() < 0.05:
                continue
            index = row * GRID_COLS + col
            eligible[index] = True
            in_place = float((pa * pb).mean())
            moved = float(max((pa * pm).mean(), 1e-6))
            correlation = in_place / float(pa.std() * pb.std())
            static[index] = correlation > 0.3 and in_place > 0.55 * moved
    return static, eligible


async def calibrate(client: CameraClient, settle_min: float, settle_timeout: float, job: Job,
                    min_backlash: tuple[float, float] = (0.0, 0.0)) -> Calibration:
    """Measure the camera. The measured motion latency is set on the client at once, so the rest of the
    run already uses it; a run that fails or is cancelled puts the previous value back.

    min_backlash is the driver's known gear slack per axis: the result never has less.
    """
    previous = float(getattr(client, "motion_latency", DEFAULT_MOTION_LATENCY))
    try:
        latency, frame = await _measure_latency(client, settle_min, settle_timeout, job)
        calibration = await _calibrate_axes(client, settle_min, settle_timeout, job, frame, min_backlash)
    except BaseException:
        client.motion_latency = previous
        raise
    calibration.motion_latency = latency
    return calibration


async def _measure_latency(
    client: CameraClient, settle_min: float, settle_timeout: float, job: Job
) -> tuple[float | None, np.ndarray]:
    """Time how long a pan move takes to show in the pictures, then move back.

    Returns the latency to use (None if the move never showed) and a still frame at the starting view.
    The time runs from sending the command, not from its answer: a camera that answers only after the
    motor has run (an emulated move) would otherwise look faster than it is for short moves.

    The value used is the measurement plus a margin, and it may be lower than the driver's value. A
    value that is too low makes the next wait accept the picture from before the move; one that is too
    high only slows down moves too small to see, because a visible move ends the wait as soon as it stops.
    """
    cancel = job.cancel_token
    job.update("Calibrating: timing how long a move takes to show in the pictures…")
    baseline = await wait_until_still(client, settle_min, settle_timeout, cancel)
    amount = max(LATENCY_MOVE, 2 * float(getattr(client, "move_quantum", 0.0) or 0.0))
    cancel.check()
    sent_at = time.monotonic()
    await move_by(client, amount, 0.0)
    measured = await seconds_until_motion(client, baseline, sent_at, LATENCY_TIMEOUT, cancel)
    latency = None
    if measured is None:
        current = float(getattr(client, "motion_latency", DEFAULT_MOTION_LATENCY))
        message = (f"The test move did not show in the pictures within {LATENCY_TIMEOUT:.0f} s, so the motion "
                   f"latency was not measured; keeping {current:.1f} s.")
        logger.warning(message)
        job.update(message, level="warning")
    else:
        latency = round(measured * LATENCY_FACTOR + LATENCY_POLLS * settle.POLL_INTERVAL, 2)
        client.motion_latency = latency
        job.update(f"A move shows in the pictures {measured:.1f} s after the command; "
                   f"waiting up to {latency:.1f} s for moves too small to see.")
    await wait_until_still(client, settle_min, settle_timeout, cancel)
    cancel.check()
    await move_by(client, -amount, 0.0)
    frame = await wait_until_still(client, settle_min, settle_timeout, cancel)
    return latency, frame


async def _calibrate_axes(
    client: CameraClient, settle_min: float, settle_timeout: float, job: Job, frame: np.ndarray,
    min_backlash: tuple[float, float] = (0.0, 0.0),
) -> Calibration:
    cancel = job.cancel_token

    async def still() -> np.ndarray:
        return await wait_until_still(client, settle_min, settle_timeout, cancel)

    height, width = frame.shape[:2]
    scale = work_scale(frame)
    state = {"s": structure(frame), "moves": 0}
    votes = np.zeros((2, GRID_ROWS * GRID_COLS))  # per axis: overlays stay put for pan AND tilt moves
    eligible_counts = np.zeros((2, GRID_ROWS * GRID_COLS))
    expected_moves = 34

    async def move(pan: float, tilt: float, check: bool = True) -> np.ndarray:
        cancel.check()
        await move_by(client, pan, tilt)
        new_s = structure(await still())
        dx, dy, _ = global_shift(state["s"], new_s)
        if check and tracking_score(state["s"], new_s, dx, dy) < TRACKING_MIN:
            raise CalibrationError(
                "Lost track of the picture during calibration. Point the camera at a detailed, still scene and try again."
            )
        if check and math.hypot(dx, dy) > 6:
            static, eligible = _static_cells(state["s"], new_s, dx, dy)
            axis_index = 0 if abs(pan) >= abs(tilt) else 1
            votes[axis_index] += static & eligible
            eligible_counts[axis_index] += eligible
        state["s"] = new_s
        state["moves"] += 1
        job.progress = min(0.97, state["moves"] / expected_moves)
        return np.array([dx, dy]) / scale

    columns, backlash, min_steps, repeatability, probes = [], [], [], [], []
    # Some cameras cannot move less than a fixed amount (one motor burst on a Gwell). Moves below it would
    # measure nothing, so the probes and the smallest step never go below it. 0 for most cameras.
    quantum = float(getattr(client, "move_quantum", 0.0) or 0.0)
    for axis, name in ((0, "pan"), (1, "tilt")):
        def vec(amount: float, axis: int = axis) -> tuple[float, float]:
            return (amount, 0.0) if axis == 0 else (0.0, amount)

        job.update(f"Calibrating {name}: taking up gear slack and finding a good test-move size…")
        probe, travelled, last, settled = max(FIRST_PROBE, quantum), 0.0, None, False
        for _ in range(MAX_SEARCH_MOVES):
            magnitude = float(np.linalg.norm(await move(*vec(probe))))
            travelled += probe
            if magnitude > 0.09 * width and probe / 2 >= quantum:
                probe, last = probe / 2, None
                continue
            steady = last is not None and magnitude >= 3 and 0.75 <= magnitude / max(last, 1e-6) <= 1.33
            last = magnitude
            if not steady:
                if travelled > MAX_REVERSAL:
                    break
                continue  # still taking up slack (or the motor's first move after a change)
            if magnitude >= 0.015 * width:
                settled = True
                break
            if probe >= MAX_PROBE:
                break
            probe, last = min(probe * 2, MAX_PROBE), None
        if not settled:
            raise CalibrationError(
                f"The camera did not visibly {name} at a steady rate. Check that it supports ONVIF RelativeMove and "
                "is not at the end of its range."
            )

        job.update(f"Calibrating {name}: measuring direction, step size and consistency…")
        forward = []
        for _ in range(3):
            forward.append(await move(*vec(probe)))
            travelled += probe
        column_fwd = np.mean(forward, axis=0) / probe
        column_norm = float(np.linalg.norm(column_fwd))
        if column_norm < 1e-6:
            raise CalibrationError(f"The {name} movement could not be measured.")
        unit = column_fwd / column_norm

        job.update(f"Calibrating {name}: measuring gear slack…")
        reversed_cmd, moved_units, slack = 0.0, 0.0, None
        while reversed_cmd < MAX_REVERSAL:
            out = await move(*vec(-probe))
            travelled -= probe
            reversed_cmd += probe
            step_units = float(np.dot(-out, unit)) / column_norm
            moved_units += step_units
            if step_units >= 0.8 * probe:  # moving at the full rate again: the slack is used up
                slack = max(0.0, reversed_cmd - moved_units)
                break
        if slack is None:
            raise CalibrationError(
                f"The picture stopped moving when {name} changed direction (more than {MAX_REVERSAL} units of gear slack, "
                "or the camera is at the end of its range). Calibrate at a preset away from the limits."
            )
        backward = []
        for _ in range(2):
            backward.append(-(await move(*vec(-probe))))
            travelled -= probe
        full_moves = forward + backward
        column = np.mean(full_moves, axis=0) / probe
        column_norm = float(np.linalg.norm(column))
        unit = column / column_norm
        floor = float(min_backlash[axis])
        if slack < floor:
            job.update(f"Calibrating {name}: measured {slack:.4f} units of gear slack; this camera is known to have "
                       f"at least {floor:.4f}, so that is used.")
            slack = floor
        backlash.append(float(slack))
        repeatability.append(float(np.std([float(np.dot(v, unit)) for v in full_moves])))

        job.update(f"Calibrating {name}: finding the smallest step the motor can make…")
        min_step = max(probe / 4, quantum)
        for fraction in (4, 8, 16, 32):
            q = probe / fraction
            if q < quantum:
                break  # the camera cannot make a smaller move
            out = await move(*vec(-q))  # same direction as the last move, so no slack
            travelled -= q
            moved = float(np.dot(-out, unit))
            if moved >= max(0.8, 0.5 * column_norm * q):
                min_step = q
            else:
                break
        await move(*vec(-travelled), check=False)  # back to where this axis started
        columns.append(column)
        min_steps.append(float(min_step))
        probes.append(float(probe))

    jacobian = np.column_stack(columns)
    norms = np.linalg.norm(jacobian, axis=0)
    if abs(np.linalg.det(jacobian)) < 0.3 * norms[0] * norms[1]:
        raise CalibrationError("Pan and tilt move the picture in almost the same direction; calibration is not usable.")
    static_on_axis = (eligible_counts >= 3) & (votes >= 0.6 * np.maximum(eligible_counts, 1))
    overlay_set = {int(i) for i in np.flatnonzero(static_on_axis[0] & static_on_axis[1])}
    either = static_on_axis[0] | static_on_axis[1]
    for index in sorted(overlay_set):  # overlay text is a line: grow along the row into partly-static cells
        row, col = divmod(index, GRID_COLS)
        for step in (-1, 1):
            c = col + step
            while 0 <= c < GRID_COLS and either[row * GRID_COLS + c]:
                overlay_set.add(row * GRID_COLS + c)
                c += step
    overlay = sorted(overlay_set)
    min_step_px = max(min_steps[i] * norms[i] for i in range(2))
    expected_precision = float(max(1.0, 0.6 * min_step_px))
    return Calibration(
        jacobian=jacobian.tolist(),
        backlash=backlash,
        min_step=min_steps,
        repeatability_px=repeatability,
        expected_precision_px=expected_precision,
        overlay_cells=overlay,
        probe=probes,
        frame_width=width,
        frame_height=height,
        calibrated_at=dt.datetime.now(dt.UTC).isoformat(),
        min_command=float(getattr(client, "min_command", 0.0) or 0.0),
        backlash_floor=[float(v) for v in min_backlash],
    )
