"""The closed correction loop.

Safety rules (each one guards against a real way cheap PTZ corrections go wrong):
  * direction and step size come from calibration, never from assumptions;
  * every correction must reduce the error; if it grows, the gain is halved, and if it grows
    again (or jumps), the camera is sent back to its own preset;
  * the view may never get further than max_offset_fraction of the frame from the saved spot;
  * if tracking is lost the camera goes back to its preset instead of staying wherever it is;
  * the step-size model is updated from what each move really did (motors are inconsistent).
"""

from dataclasses import dataclass, field

import numpy as np

from app.camera.base import CameraClient
from app.control.calibration import Calibration, _motion_wait
from app.control.jobs import Job
from app.control.motion import move_by
from app.control.settle import wait_until_still
from app.vision.imaging import structure
from app.vision.lighting import describe, similarity, state_of
from app.vision.matcher import LandmarkBox, Measurement, measure

MAX_STEP_FRACTION = 0.08  # of frame width, per correction


@dataclass
class RefData:
    id: str
    label: str
    image: np.ndarray
    s: np.ndarray
    offset: np.ndarray  # content position relative to the master reference (full px)
    lighting: dict
    is_master: bool


@dataclass
class AlignTarget:
    camera_id: str
    preset_id: str
    preset_token: str
    preset_name: str
    refs: list[RefData]
    landmarks: list[LandmarkBox]  # normalised to the master reference
    ignore_cells: list[int]
    calibration: Calibration | None
    tolerance_px: float = 6.0
    max_iterations: int = 8
    max_offset_fraction: float = 0.15
    step_gain: float = 0.75
    settle_min: float = 0.8
    settle_timeout: float = 10.0


@dataclass
class Match:
    ref: RefData
    measurement: Measurement
    d: np.ndarray  # current content relative to the master reference (full px)


@dataclass
class AlignOutcome:
    ok: bool
    status: str
    message: str
    offset_px: list[float] = field(default_factory=lambda: [0.0, 0.0])
    initial_offset_px: list[float] = field(default_factory=lambda: [0.0, 0.0])
    corrections: int = 0
    reference_id: str | None = None
    reference_label: str | None = None
    confidence: float = 0.0
    steps: list[dict] = field(default_factory=list)
    final_frame: np.ndarray | None = None
    final_match: Match | None = None

    def as_dict(self) -> dict:
        return {
            "ok": self.ok, "status": self.status, "message": self.message,
            "offset_px": [round(v, 1) for v in self.offset_px],
            "initial_offset_px": [round(v, 1) for v in self.initial_offset_px],
            "corrections": self.corrections, "reference_id": self.reference_id,
            "reference_label": self.reference_label, "confidence": round(self.confidence, 3), "steps": self.steps,
        }


def boxes_for(ref: RefData, landmarks: list[LandmarkBox]) -> list[LandmarkBox]:
    h, w = ref.image.shape[:2]
    ox, oy = ref.offset[0] / w, ref.offset[1] / h
    return [LandmarkBox(b.id, b.x + ox, b.y + oy, b.w, b.h) for b in landmarks]


def match_reference(target: AlignTarget, ref: RefData, frame: np.ndarray, cur_s: np.ndarray | None = None) -> Match:
    shift_fraction = max(0.2, target.max_offset_fraction + 0.05)
    same_size = frame.shape[:2] == ref.image.shape[:2]
    m = measure((ref.image, ref.s), frame, boxes_for(ref, target.landmarks), target.ignore_cells,
                max_shift_fraction=shift_fraction, current_structure=cur_s if same_size else None)
    return Match(ref, m, np.array([m.dx, m.dy]) + ref.offset)


def match_best(target: AlignTarget, frame: np.ndarray) -> tuple[Match | None, str]:
    """Try samples of the frame's lighting state first, then the most similar lighting; return the most
    confident reliable match. A confident match (0.85) ends the search early."""
    lighting = describe(frame)
    frame_state = lighting["state"]
    ordered = sorted(target.refs, key=lambda r: (state_of(r.lighting) == frame_state, similarity(lighting, r.lighting),
                                                 r.is_master), reverse=True)
    cur_s = structure(frame)
    best: Match | None = None
    reasons = []
    for ref in ordered:
        match = match_reference(target, ref, frame, cur_s)
        if match.measurement.ok:
            if best is None or match.measurement.confidence > best.measurement.confidence:
                best = match
            if match.measurement.confidence >= 0.85:
                break
        else:
            reasons.append(f"{ref.label}: {match.measurement.reason}")
    return best, "; ".join(reasons)


def _err(d: np.ndarray) -> float:
    return float(max(abs(d[0]), abs(d[1])))


VISIBLE_MOVE_PX = 4.0  # a predicted correction at least this large must show before its picture counts


async def align(client: CameraClient, target: AlignTarget, job: Job, skip_goto: bool = False) -> AlignOutcome:
    cancel = job.cancel_token
    cal = target.calibration

    async def still(moved_from: np.ndarray | None = None) -> np.ndarray:
        # After a correction big enough to see, wait until the picture has moved and stopped. Trusting the
        # measured latency alone takes a frame from before the move when pictures arrive late (re-encoders).
        if moved_from is None:
            return await wait_until_still(client, target.settle_min, target.settle_timeout, cancel)
        return await wait_until_still(client, target.settle_min, target.settle_timeout, cancel, moved_from=moved_from,
                                      motion_wait=_motion_wait(client, target.settle_timeout))

    async def revert(status: str, message: str, d: np.ndarray, d0: np.ndarray, steps: list, match: Match | None) -> AlignOutcome:
        job.update("Sending the camera back to its own preset…", level="warning")
        await client.goto_preset(target.preset_token)
        return AlignOutcome(False, status, message, d.tolist(), d0.tolist(), len(steps),
                            match.ref.id if match else None, match.ref.label if match else None,
                            match.measurement.confidence if match else 0.0, steps)

    if not target.refs:
        return AlignOutcome(False, "not_configured", "This preset has no saved reference view yet.")

    if not skip_goto:
        job.update(f"Moving to preset “{target.preset_name}”…", 0.05)
        cancel.check()
        await client.goto_preset(target.preset_token)
    job.update("Waiting for the camera to stop…", 0.1)
    frame = await still()
    match, reasons = match_best(target, frame)
    if match is None:
        return AlignOutcome(False, "no_reference",
                            "None of the saved references match the current view or lighting, so the camera was left at its own preset. "
                            + (f"({reasons})" if reasons else ""), final_frame=frame)

    d0 = match.d.copy()
    d = d0.copy()
    tol = target.tolerance_px
    width = frame.shape[1]
    limit = target.max_offset_fraction * width
    job.update(f"Off by {d[0]:+.1f}, {d[1]:+.1f} px (matched “{match.ref.label}”, confidence {match.measurement.confidence:.0%})", 0.2)

    def outcome(ok, status, message, steps, m: Match, frame) -> AlignOutcome:
        return AlignOutcome(ok, status, message, d.tolist(), d0.tolist(), len(steps), m.ref.id, m.ref.label,
                            m.measurement.confidence, steps, frame, m)

    if _err(d) <= tol:
        return outcome(True, "aligned", f"Already within {_err(d):.1f} px of the saved spot; no correction needed.", [], match, frame)
    if cal is None:
        return outcome(False, "not_calibrated",
                       f"The view is {_err(d):.0f} px off, but this camera is not calibrated yet, so nothing was corrected.",
                       [], match, frame)
    if float(np.linalg.norm(d)) > limit:
        return outcome(False, "too_far",
                       f"The view is {np.linalg.norm(d):.0f} px from the saved spot, beyond the {limit:.0f} px safety limit. "
                       "Left at the camera's own preset.", [], match, frame)

    if cal.min_command > getattr(client, "min_command", 0.0):  # skip re-learning the limit after a restart
        client.min_command = cal.min_command
    J = cal.J.copy()
    J_inv = np.linalg.inv(J)
    gain = target.step_gain
    # Gear slack is large on a Tapo (tilt ≈ 0.065 units ≈ 70 px): a correction against the engaged side is
    # swallowed unless the slack is added. Per axis we track where the motor sits inside the slack:
    # 0 = engaged for − moves, slack = engaged for + moves, None = unknown (right after a preset recall).
    # The slack itself is re-measured on every full reversal (commanded minus moved): calibration reads it from
    # one reversal of noisy moves, so it can be off by as much as the slack itself.
    slack = [float(b) for b in cal.backlash]
    floor = [float(b) for b in cal.backlash_floor]  # the driver's known minimum: a re-measurement never goes below
    slack_seen = [0, 0]
    gear: list[float | None] = [None, None]

    def takeup(axis: int, direction: int) -> float:
        """Motor travel that a move in this direction loses before the picture moves (gear position known)."""
        return slack[axis] - gear[axis] if direction > 0 else gear[axis]
    quantum = float(getattr(client, "move_quantum", 0.0) or 0.0)  # 0: the camera makes moves of any size
    growth = 0
    wobbles = 0
    wobble = max(3.0 * tol, 3.0 * cal.expected_precision_px)  # error band where the motor's scatter dominates
    steps: list[dict] = []

    for iteration in range(1, target.max_iterations + 1):
        cancel.check()
        g = gain if _err(d) > 3 * tol else min(1.0, gain + 0.15)
        u = -g * (J_inv @ d)
        for axis in range(2):
            if abs(u[axis]) < cal.min_step[axis]:
                needed_px = abs(u[axis]) * float(np.linalg.norm(J[:, axis]))
                step_px = cal.min_step[axis] * float(np.linalg.norm(J[:, axis]))
                # A camera that moves in whole steps cannot split one: rounding a small error up to a step only
                # helps when the error is at least half a step, otherwise it lands further off than it was.
                worth_it = needed_px >= 0.5 * tol and (not quantum or needed_px >= 0.5 * step_px)
                u[axis] = np.sign(u[axis]) * cal.min_step[axis] if worth_it else 0.0
        if not np.any(u):
            break
        predicted = float(np.linalg.norm(J @ u))
        if predicted > MAX_STEP_FRACTION * width:
            u *= MAX_STEP_FRACTION * width / predicted
        if quantum:
            # The camera moves in whole steps: a smaller step would be lost, even if one step is a large move.
            for axis in range(2):
                if u[axis] and abs(u[axis]) < quantum:
                    u[axis] = np.sign(u[axis]) * quantum if abs(u[axis]) >= quantum / 2 else 0.0
            if not np.any(u):
                break
        command = u.copy()
        allowance = 0.0  # extra px a step may land off because the slack state was unknown
        full_reversal = []  # axes whose step adds the whole slack: they measure it
        for axis in range(2):
            if u[axis]:
                direction = 1 if u[axis] > 0 else -1
                if gear[axis] is not None:
                    extra = takeup(axis, direction)
                    command[axis] += direction * extra
                    if slack[axis] > 0 and extra >= 0.8 * slack[axis]:
                        full_reversal.append(axis)
                elif slack[axis] > 0:
                    command[axis] += direction * slack[axis] * 0.5  # expected value; ±half the slack
                    allowance += 0.5 * slack[axis] * float(np.linalg.norm(J[:, axis]))
        uncertain = allowance > 0.5 * tol

        job.update(f"Correction {iteration}: pan {command[0]:+.4f}, tilt {command[1]:+.4f}", 0.2 + 0.7 * iteration / target.max_iterations)
        before = frame
        moves = await move_by(client, float(command[0]), float(command[1]))
        # What the motor really did: a client that rounds moves to whole steps reports it in last_move.
        reported = moves == 1 and getattr(client, "last_move", None) is not None
        made = np.array(client.last_move, dtype=float) if reported else command
        visible = float(np.linalg.norm(J @ made)) >= VISIBLE_MOVE_PX
        frame = await still(before if visible else None)
        new_match = match_reference(target, match.ref, frame)
        if not new_match.measurement.ok:
            fallback, _ = match_best(target, frame)
            if fallback is None:
                steps.append({"iteration": iteration, "move": command.round(5).tolist(), "lost": True})
                return await revert("lost", "Lost track of the landmarks after a correction, so the camera was sent back to its preset.",
                                    d, d0, steps, match)
            new_match = fallback
        d_new = new_match.d
        steps.append({
            "iteration": iteration, "move": command.round(5).tolist(),
            "before": d.round(1).tolist(), "after": d_new.round(1).tolist(),
            "confidence": round(new_match.measurement.confidence, 3), "reference": new_match.ref.label,
        })
        job.update(f"Now off by {d_new[0]:+.1f}, {d_new[1]:+.1f} px")

        if float(np.linalg.norm(d_new)) > limit:
            d = d_new
            return await revert("reverted", "A correction pushed the view past the safety limit, so the camera was sent back to its preset. "
                                "Please re-run calibration.", d, d0, steps, new_match)
        actual = J_inv @ (d_new - d)  # what the camera really did, in units
        for axis in range(2):
            if u[axis]:
                direction = 1 if u[axis] > 0 else -1
                moved = float(actual[axis]) * direction
                travel = abs(float(made[axis]))
                if moved >= 0.3 * abs(u[axis]):
                    # The picture moved, so the slack is used up: the gears are engaged in this direction.
                    if axis in full_reversal:
                        measured = min(max(travel - moved, 0.0), travel)
                        slack_seen[axis] += 1
                        slack[axis] = measured if slack_seen[axis] == 1 else 0.5 * (slack[axis] + measured)
                        slack[axis] = max(slack[axis], floor[axis])
                    gear[axis] = slack[axis] if direction > 0 else 0.0
                    continue
                # (Almost) all of the command went into the slack.
                if gear[axis] is None:
                    # It wasn't engaged this way (or it would have moved), so assume it started at the far side.
                    gear[axis] = 0.0 if direction > 0 else slack[axis]
                position = gear[axis] + direction * travel
                if direction > 0 and position > slack[axis]:
                    slack[axis] = position  # more slack than we thought; at least this much
                elif direction < 0 and position < 0:
                    slack[axis] -= position  # same, measured from the other side
                    position = 0.0
                gear[axis] = min(max(position, 0.0), slack[axis])
        before, after = float(np.linalg.norm(d)) + allowance, float(np.linalg.norm(d_new))
        if not uncertain and after > before and after <= wobble:
            # Close to the spot, a step that does not help is the motor's own scatter, not divergence:
            # going back to the preset would be far worse. Settle for the best we can do.
            wobbles += 1
            if wobbles >= 2:
                d, match = d_new, new_match
                break
        if after > before * 1.15 + 2.0 and after > wobble + allowance:
            growth += 1
            if growth >= 2 or after > before * 1.6 + 4.0:
                d = d_new
                return await revert("reverted", "Corrections were making the view worse, so the camera was sent back to its preset. "
                                    "Please re-run calibration.", d, d0, steps, new_match)
            gain *= 0.5
            job.update("That step overshot; using smaller steps.", level="warning")
        # Learn from what the move really did (Broyden update), but never flip a direction. Only from steps
        # with no slack added: on those, a miss is the slack estimate's error, not the step size's.
        step = made if reported else u
        if np.any(step) and np.allclose(command, u):
            observed = d_new - d
            J_try = J + 0.5 * np.outer(observed - J @ step, step) / float(step @ step)
            same_signs = np.all(np.sign(np.diag(J_try)) == np.sign(np.diag(J)))
            det, det_try = np.linalg.det(J), np.linalg.det(J_try)
            if same_signs and np.sign(det) == np.sign(det_try) and abs(det_try) > 0.2 * abs(det):
                J, J_inv = J_try, np.linalg.inv(J_try)
        d = d_new
        match = new_match
        if _err(d) <= tol:
            return outcome(True, "aligned", f"Aligned to within {_err(d):.1f} px after {iteration} correction(s).", steps, match, frame)

    if not steps:
        # Every axis was below half of the smallest step the motor makes: any move would land further off.
        return outcome(True, "improved",
                       f"{_err(d):.1f} px from the saved spot, less than half of the smallest step the motor can "
                       f"make; left as it is.", steps, match, frame)
    if _err(d) < _err(d0):
        return outcome(True, "improved",
                       f"Got to {_err(d):.1f} px from the saved spot (started at {_err(d0):.1f} px); "
                       f"the motor cannot reliably step finer than the {tol:.0f} px tolerance here.", steps, match, frame)
    return await revert("reverted", "Corrections did not improve the view, so the camera was sent back to its preset.", d, d0, steps, match)
