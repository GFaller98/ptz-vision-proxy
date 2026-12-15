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
  return          one move back to the start, checked against the first picture and corrected (up to
                  twice) while it is off by more than half a step

An axis parked near an end stop cannot move one way: when several probes in a row show no motion after
more travel than any gear slack, that is taken as the end of the range and the axis is measured the
other way instead (the column per + unit comes out the same). The camera goes back to where each axis
started also when calibration fails or is cancelled; moves that pushed against an end stop moved
nothing, so they are not undone. A cancel because Frigate takes the camera over sends no move back.

A driver can state a minimum gear slack per axis (DriverCapabilities.min_backlash). The slack used is the
larger of that and the measured one: on a camera that swings after a move, one reversal can hide it.
"""

import asyncio
import datetime as dt
import logging
import math
import time
from dataclasses import asdict, dataclass, field

import cv2
import numpy as np

from app.camera.base import CameraClient
from app.control import settle
from app.control.jobs import FRIGATE_TAKES_OVER, Job, JobCancelled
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
# A calibration move should show, so its wait holds out for the picture to move instead of trusting the
# latency: through a re-encoder the delay varies (4.5 to 7 s seen with 4.8 s measured). It gives up after
# this long (and at the settle timeout), as a move against an end stop or into gear slack shows nothing.
MOTION_WAIT_FACTOR = 2.0
MOTION_WAIT_EXTRA = 0.5  # seconds
NO_MOTION_PX = 3.0  # a move that shifts the picture less than this (full-res px) did not move it
END_STOP_MOVES = 3  # this many probes in a row without motion, and
END_STOP_TRAVEL = 0.1  # at least this much travel (well over a Tapo's 0.065 tilt slack): the end of the range
RETURN_CORRECTIONS = 2  # picture-checked corrections after the move back (the first may still be eaten by slack)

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

    A client that dead-reckons its position (pose, set_pose: no position readout) counts every move it sends,
    including the ones calibration pushes against an end stop. Saved views on such a camera are positions
    it stores, so its estimate is put right at the end: the starting pose plus the travel that really moved
    the camera, which is none for an axis the pictures show back where it started.
    """
    previous = float(getattr(client, "motion_latency", DEFAULT_MOTION_LATENCY))
    start_pose = list(client.pose) if hasattr(client, "pose") and hasattr(client, "set_pose") else None
    travels: list[_Travel] = []
    interrupted = False
    try:
        latency, frame, before = await _measure_latency(client, settle_min, settle_timeout, job)
        calibration = await _calibrate_axes(client, settle_min, settle_timeout, job, frame, min_backlash, before,
                                            travels)
    except BaseException as exc:
        client.motion_latency = previous
        interrupted = isinstance(exc, asyncio.CancelledError)  # cut off part-way: the travel count is not known
        raise
    finally:
        if start_pose is not None and travels and not interrupted:
            _restore_pose(client, job, start_pose, travels)
    calibration.motion_latency = latency
    return calibration


def _restore_pose(client: CameraClient, job: Job, start_pose: list[float], travels: list["_Travel"]) -> None:
    pose = [start_pose[axis] + (travels[axis].units if axis < len(travels) else 0.0) for axis in range(2)]
    try:
        client.set_pose(*pose)
    except Exception as exc:
        logger.warning("Could not correct the camera's stored position after calibration: %s", exc)
        job.update(f"Could not correct the camera's stored position after calibration: {exc}", level="warning")


async def _measure_latency(
    client: CameraClient, settle_min: float, settle_timeout: float, job: Job
) -> tuple[float | None, np.ndarray, np.ndarray]:
    """Time how long a pan move takes to show in the pictures, then move back.

    Returns the latency to use (None if the move never showed), a still frame at the starting view after
    the move back, and the one from before the test move (the move back may miss by the gear slack).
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
    try:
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
        moved = await wait_until_still(client, settle_min, settle_timeout, cancel)
        cancel.check()
    except BaseException as exc:
        if not isinstance(exc, asyncio.CancelledError):
            await _best_effort(job, "pan", move_by(client, -amount, 0.0))
        raise
    await move_by(client, -amount, 0.0)
    frame = await wait_until_still(client, settle_min, settle_timeout, cancel, moved_from=moved,
                                   motion_wait=_motion_wait(client, settle_timeout))
    return latency, frame, baseline


def _motion_wait(client: CameraClient, settle_timeout: float) -> float:
    """How long to wait for a move that should show before taking it as one that did not move."""
    latency = float(getattr(client, "motion_latency", DEFAULT_MOTION_LATENCY))
    return min(settle_timeout, MOTION_WAIT_FACTOR * latency + MOTION_WAIT_EXTRA)


async def _best_effort(job: Job, name: str, work) -> None:
    """Move the camera back after a failure or a cancel. A problem here is logged, never raised: the original
    error is the one to report."""
    try:
        await work
    except Exception as exc:
        message = f"Could not move {name} back to where calibration started: {exc}"
        logger.warning(message)
        job.update(message, level="warning")


class _EndStop(Exception):
    """The picture stopped moving while the motor was driven one way: the end of the axis' range."""

    def __init__(self, message: str, blocked: float = 0.0, moves: int = 0) -> None:
        super().__init__(message)
        self.blocked = blocked  # motor travel that moved nothing, in units
        self.moves = moves


@dataclass
class _Travel:
    """Where one axis is, relative to where calibration started on it."""

    units: float = 0.0  # net motor travel that moved the picture; moves against an end stop are not counted
    last: float = 0.0  # direction of the last move (+1/-1), for the gear slack of a correction
    column: np.ndarray | None = None  # image px per unit, once measured
    rough: np.ndarray | None = None  # image px per unit from the probes that moved, before it is measured
    backlash: float = 0.0
    min_step: float = 0.0

    def add(self, amount: float, counted: float | None = None) -> None:
        self.units += amount if counted is None else counted
        self.last = math.copysign(1.0, amount)


async def _calibrate_axes(
    client: CameraClient, settle_min: float, settle_timeout: float, job: Job, frame: np.ndarray,
    min_backlash: tuple[float, float] = (0.0, 0.0), before: np.ndarray | None = None,
    travels: list[_Travel] | None = None,
) -> Calibration:
    """Measure both axes from the still frame. before, if given, is the view from before the latency test
    move: pan is brought back to it, not just to frame. travels, if given, receives each axis' _Travel as
    it starts: where it ended up relative to its start, also after a failure."""
    travels = [] if travels is None else travels
    cancel = job.cancel_token

    height, width = frame.shape[:2]
    scale = work_scale(frame)
    state = {"s": structure(frame), "frame": frame, "moves": 0, "pending": None}
    votes = np.zeros((2, GRID_ROWS * GRID_COLS))  # per axis: overlays stay put for pan AND tilt moves
    eligible_counts = np.zeros((2, GRID_ROWS * GRID_COLS))
    expected_moves = 34

    async def move(pan: float, tilt: float, check: bool = True) -> np.ndarray:
        """Move and return the picture shift (full-res px). Every calibration move should show, so the wait
        takes a frame only once the picture has moved, or after a bounded wait if it really did not."""
        cancel.check()
        await move_by(client, pan, tilt)
        state["pending"] = (pan, tilt)  # made but not yet measured: an error or a cancel from here still undoes it
        frame = await wait_until_still(client, settle_min, settle_timeout, cancel, moved_from=state["frame"],
                                       motion_wait=_motion_wait(client, settle_timeout))
        new_s = structure(frame)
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
        state["s"], state["frame"], state["pending"] = new_s, frame, None
        state["moves"] += 1
        job.progress = min(0.97, state["moves"] / expected_moves)
        return np.array([dx, dy]) / scale

    # Some cameras cannot move less than a fixed amount (one motor burst on a Gwell). Moves below it would
    # measure nothing, so the probes and the smallest step never go below it. 0 for most cameras.
    quantum = float(getattr(client, "move_quantum", 0.0) or 0.0)

    # Two moves alike count as steady. A camera that moves in whole bursts varies more (26 to 40 px per
    # burst seen on a Gwell A28b), so its band is wider.
    steady_band = (0.6, 1.6) if quantum > 0 else (0.75, 1.33)

    async def measure(
        axis: int, name: str, sign: float, travel: _Travel, after: _EndStop | None = None,
    ) -> tuple[np.ndarray, float, float, float, float]:
        """Measure one axis, driving it first in the direction of sign. Raises _EndStop when the picture stops
        moving that way. after is the end stop the other direction ran into: driving back first retraces the
        travel that moved nothing there (gear slack can look like an end stop), so that much more is allowed.
        Returns (column, slack, min_step, repeatability, probe)."""
        def vec(amount: float) -> tuple[float, float]:
            return (amount, 0.0) if axis == 0 else (0.0, amount)

        job.update(f"Calibrating {name}: taking up gear slack and finding a good test-move size…")
        probe, searched, last, settled = max(FIRST_PROBE, quantum), 0.0, None, False
        blocked_moves, blocked_travel = 0, 0.0
        end_stop_travel = max(END_STOP_TRAVEL, 2 * float(min_backlash[axis])) + (after.blocked if after else 0.0)
        moving, rough = 0, []  # probes in a row that moved the picture; px per unit of those after the first
        for _ in range(MAX_SEARCH_MOVES + (after.moves if after else 0)):
            out = await move(*vec(sign * probe))
            magnitude = float(np.linalg.norm(out))
            searched += probe
            if magnitude < NO_MOTION_PX:  # gear slack, or the end of the range: the picture did not move
                travel.add(sign * probe, counted=0.0)
                blocked_moves, blocked_travel, moving = blocked_moves + 1, blocked_travel + probe, 0
                if blocked_moves >= END_STOP_MOVES and blocked_travel >= end_stop_travel - 1e-9:
                    raise _EndStop(f"the picture stopped moving after {blocked_moves} {name} moves "
                                   f"({blocked_travel:.2f} units) in the {'+' if sign > 0 else '−'} direction",
                                   blocked_travel, blocked_moves)
            else:
                travel.add(sign * probe)
                blocked_moves, blocked_travel, moving = 0, 0.0, moving + 1
                # A rough response for the way back if calibration stops here. The first move after a stretch
                # of slack is partly eaten by it, so it counts only while it is the only one.
                sample = out / (sign * probe)
                if moving > 1:
                    rough.append(sample)
                travel.rough = np.mean(rough, axis=0) if rough else (sample if travel.rough is None else travel.rough)
            if magnitude > 0.09 * width and probe / 2 >= quantum:
                probe, last = probe / 2, None
                continue
            low, high = steady_band
            steady = last is not None and magnitude >= 3 and low <= magnitude / max(last, 1e-6) <= high
            last = magnitude
            if not steady:
                if searched > MAX_REVERSAL:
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
            out = await move(*vec(sign * probe))
            magnitude = float(np.linalg.norm(out))
            if magnitude < 0.5 * last:  # stopped part-way: the end of the range
                travel.add(sign * probe, counted=sign * probe * magnitude / last if magnitude >= NO_MOTION_PX else 0.0)
                raise _EndStop(f"the {name} movement stopped short in the {'+' if sign > 0 else '−'} direction")
            travel.add(sign * probe)
            forward.append(out / (sign * probe))
        column = np.mean(forward, axis=0)  # image px per + unit, whichever way the axis was driven
        column_norm = float(np.linalg.norm(column))
        if column_norm < 1e-6:
            raise CalibrationError(f"The {name} movement could not be measured.")
        unit = column / column_norm
        travel.column = column

        def output(out: np.ndarray) -> float:  # units the axis really moved (+ direction)
            return float(np.dot(out, unit)) / column_norm

        job.update(f"Calibrating {name}: measuring gear slack…")
        reversed_cmd, moved_units, slack = 0.0, 0.0, None
        while reversed_cmd < MAX_REVERSAL:
            out = await move(*vec(-sign * probe))
            reversed_cmd += probe
            step_units = -sign * output(out)
            travel.add(-sign * probe, counted=-sign * max(step_units, 0.0))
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
            out = await move(*vec(-sign * probe))
            travel.add(-sign * probe, counted=output(out))
            backward.append(out / (-sign * probe))
        full_moves = forward + backward
        column = np.mean(full_moves, axis=0)
        column_norm = float(np.linalg.norm(column))
        unit = column / column_norm
        travel.column = column
        floor = float(min_backlash[axis])
        if slack < floor:
            job.update(f"Calibrating {name}: measured {slack:.4f} units of gear slack; this camera is known to have "
                       f"at least {floor:.4f}, so that is used.")
            slack = floor
        travel.backlash = float(slack)
        spread = float(np.std([float(np.dot(v * probe, unit)) for v in full_moves]))

        job.update(f"Calibrating {name}: finding the smallest step the motor can make…")
        min_step = max(probe / 4, quantum)
        for fraction in (4, 8, 16, 32):
            q = probe / fraction
            if q < quantum:
                break  # the camera cannot make a smaller move
            out = await move(*vec(-sign * q))  # same direction as the last move, so no slack
            travel.add(-sign * q, counted=output(out))
            moved = -sign * float(np.dot(out, unit))
            if moved >= max(0.8, 0.5 * column_norm * q):
                min_step = q
            else:
                break
        travel.min_step = float(min_step)
        return column, float(slack), float(min_step), spread, float(probe)

    async def go_back(axis: int, name: str, travel: _Travel, start: np.ndarray) -> None:
        """Undo the axis' travel, then check against the starting picture and correct up to RETURN_CORRECTIONS
        times while it is off by more than half a step. Before the axis is measured, the probes that moved give
        a rough response for that check. Leaves travel.units at what the pictures show (0 once back)."""
        def vec(amount: float) -> tuple[float, float]:
            return (amount, 0.0) if axis == 0 else (0.0, amount)

        slack = max(travel.backlash, float(min_backlash[axis]))

        async def drive(amount: float) -> None:
            command = amount
            if travel.last and math.copysign(1.0, amount) != travel.last:
                command += math.copysign(slack, amount)  # a reversal first takes up the slack
            await move(*vec(command), check=False)
            travel.add(command, counted=amount)

        if abs(travel.units) >= max(0.5 * quantum, 1e-9):  # a camera that moves in bursts cannot make less
            await drive(-travel.units)
        column = travel.column if travel.column is not None else travel.rough
        step = max(quantum, travel.min_step)
        for attempt in range(RETURN_CORRECTIONS + 1):
            dx, dy, _ = global_shift(start, state["s"])
            offset = np.array([dx, dy]) / scale
            if column is None or tracking_score(start, state["s"], dx, dy) < TRACKING_MIN:
                if float(np.linalg.norm(offset)) > 0.03 * width:
                    job.update(f"Calibrating {name}: the picture may not be back where it started "
                               f"(about {np.linalg.norm(offset):.0f} px off).", level="warning")
                return
            column_norm = float(np.linalg.norm(column))
            residual = float(np.dot(offset, column)) / column_norm ** 2  # units away from the start
            travel.units = residual
            if abs(residual) * column_norm <= max(0.5 * step * column_norm, NO_MOTION_PX):
                travel.units = 0.0  # back where it started, as far as the camera can tell
                return
            if attempt == RETURN_CORRECTIONS:
                job.update(f"Calibrating {name}: still {abs(residual) * column_norm:.0f} px from where it started.",
                           level="warning")
                return
            job.update(f"Calibrating {name}: {abs(residual) * column_norm:.0f} px from where it started; correcting.")
            await drive(-residual)

    columns, backlash, min_steps, repeatability, probes = [], [], [], [], []
    for axis, name in ((0, "pan"), (1, "tilt")):
        travel, start = _Travel(), state["s"]
        travels.append(travel)
        if axis == 0 and before is not None and before.shape == frame.shape:
            start = structure(before)
        try:
            stop = None
            for sign in (1.0, -1.0):
                try:
                    column, slack, min_step, spread, probe = await measure(axis, name, sign, travel, stop)
                    break
                except _EndStop as blocked:
                    if sign < 0:
                        raise CalibrationError(
                            f"The camera could not {name} either way: {blocked}, and the other direction was "
                            "blocked too. Check that the motor is free to move."
                        ) from None
                    stop = blocked
                    job.update(f"Calibrating {name}: {blocked}, which looks like the end of its range; "
                               "measuring in the other direction instead.", level="warning")
        except Exception as exc:
            if state["pending"]:  # a move was made but never measured: assume it went all the way
                travel.units += state["pending"][axis]
                state["pending"] = None
            if isinstance(exc, JobCancelled):
                # Stop quickly: one command back, no waiting for pictures. Not when Frigate is taking the
                # camera over: a move now would compete with its own; the stored position is still put right.
                back = -travel.units
                if job.cancel_token.reason not in FRIGATE_TAKES_OVER and abs(back) >= max(0.5 * quantum, 1e-9):
                    await _best_effort(job, name, move_by(client, *((back, 0.0) if axis == 0 else (0.0, back))))
                    travel.units = 0.0
            else:
                await _best_effort(job, name, go_back(axis, name, travel, start))
                if state["pending"]:  # the way back failed after sending a move
                    travel.units += state["pending"][axis]
                    state["pending"] = None
            raise
        await go_back(axis, name, travel, start)  # back to where this axis started
        columns.append(column)
        backlash.append(slack)
        min_steps.append(min_step)
        repeatability.append(spread)
        probes.append(probe)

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
