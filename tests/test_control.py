import asyncio

import numpy as np
import pytest

from app.camera.simulator import SimulatorCameraClient
from app.control import motion, settle
from app.control.aligner import AlignTarget, RefData, align
from app.control.calibration import Calibration, calibrate
from app.control.jobs import Job
from app.vision import landmarks as lm
from app.vision.imaging import structure
from app.vision.lighting import describe
from app.vision.matcher import LandmarkBox

PX_PER_UNIT = 1400.0


@pytest.fixture(autouse=True)
def fast_settle(monkeypatch):
    monkeypatch.setattr(settle, "POLL_INTERVAL", 0.0)
    monkeypatch.setattr(motion, "COMPOSITE_PAUSE", 0.0)


def make_sim(camera_id: str, seed: int = 7, **overrides) -> SimulatorCameraClient:
    SimulatorCameraClient.reset(camera_id, seed=seed, **overrides)
    return SimulatorCameraClient(camera_id)


def master_reference(client: SimulatorCameraClient, lighting: str = "day") -> tuple[RefData, list[LandmarkBox]]:
    _, pan, tilt = client.state.presets["1"]
    client.state.pose = [pan, tilt]
    client.state.lighting = lighting
    image, second = client.render(), client.render()
    s = structure(image)
    picks = lm.suggest(s, 3, s_stable=structure(second))
    boxes = [LandmarkBox(str(i), c.x, c.y, c.w, c.h) for i, c in enumerate(picks)]
    ref = RefData("master", "Daylight", image, s, np.zeros(2), describe(image), True)
    return ref, boxes


def target_for(ref, boxes, calibration, **overrides) -> AlignTarget:
    values = dict(camera_id="cam", preset_id="p1", preset_token="1", preset_name="Front", refs=[ref], landmarks=boxes,
                  ignore_cells=[0, 1, 2, 3], calibration=calibration, tolerance_px=4.0, settle_min=0.0, settle_timeout=2.0)
    values.update(overrides)
    return AlignTarget(**values)


def true_error_px(client: SimulatorCameraClient) -> float:
    _, pan, tilt = client.state.presets["1"]
    return float(np.hypot(client.state.pose[0] - pan, client.state.pose[1] - tilt) * PX_PER_UNIT)


async def test_calibration_measures_an_upside_down_imprecise_camera():
    client = make_sim("cal", inverted=True)
    job = Job(camera_id="cal", kind="calibrate")
    cal = await calibrate(client, 0.0, 2.0, job)
    J = cal.J
    assert cal.pan_inverted and cal.tilt_inverted  # upside-down detected from images, not assumed
    assert J[0, 0] == pytest.approx(PX_PER_UNIT, rel=0.15)
    assert J[1, 1] == pytest.approx(-PX_PER_UNIT, rel=0.15)
    assert abs(J[0, 1]) < 0.1 * PX_PER_UNIT and abs(J[1, 0]) < 0.1 * PX_PER_UNIT
    assert 0.001 < cal.backlash[0] < 0.008  # simulated 0.004
    assert 0 in cal.overlay_cells or 1 in cal.overlay_cells  # the on-screen clock
    assert cal.summary()["mounting"] == "upside-down"


@pytest.mark.parametrize("seed", [1, 2, 3, 4, 5])
async def test_alignment_converges_from_imprecise_preset_recall(seed):
    client = make_sim(f"align{seed}", seed=seed, inverted=True)
    ref, boxes = master_reference(client)
    cal = await calibrate(client, 0.0, 2.0, Job(camera_id="c", kind="calibrate"))
    job = Job(camera_id="c", kind="align")
    outcome = await align(client, target_for(ref, boxes, cal), job)
    assert outcome.ok, (outcome.status, outcome.message, outcome.steps)
    assert outcome.status in {"aligned", "improved"}
    assert true_error_px(client) <= 6.0, (true_error_px(client), outcome.steps)
    assert outcome.corrections <= 5


async def test_alignment_works_from_an_infrared_frame_against_an_infrared_reference_set():
    client = make_sim("ir", seed=11, inverted=True)
    day_ref, boxes = master_reference(client, "day")
    client.state.lighting = "night_ir"
    _, pan, tilt = client.state.presets["1"]
    client.state.pose = [pan, tilt]
    ir_image = client.render()
    ir_ref = RefData("ir", "Night (infrared)", ir_image, structure(ir_image), np.zeros(2), describe(ir_image), False)
    cal = await calibrate(client, 0.0, 2.0, Job(camera_id="c", kind="calibrate"))
    client.state.lighting = "night_ir"
    outcome = await align(client, target_for(day_ref, boxes, cal, refs=[day_ref, ir_ref]), Job(camera_id="c", kind="align"))
    assert outcome.ok, outcome.message
    assert outcome.reference_label == "Night (infrared)"
    assert true_error_px(client) <= 6.0


async def test_wrong_direction_calibration_is_caught_and_camera_returns_to_preset():
    client = make_sim("wrong", seed=3, inverted=True, preset_error=0.03)
    ref, boxes = master_reference(client)
    good = await calibrate(client, 0.0, 2.0, Job(camera_id="c", kind="calibrate"))
    bad = Calibration.from_dict({**good.to_dict(), "jacobian": (-good.J).tolist()})  # a wrong-direction calibration: inverted signs
    client.state.moves.clear()
    outcome = await align(client, target_for(ref, boxes, bad, tolerance_px=2.0), Job(camera_id="c", kind="align"))
    assert not outcome.ok
    assert outcome.status == "reverted"
    assert client.state.moves[-1][0] == "preset"  # left at the camera's preset, not somewhere far away
    relative = [m for m in client.state.moves if m[0] == "relative"]
    assert len(relative) <= 3


async def test_view_that_matches_no_reference_is_left_alone():
    client = make_sim("none", seed=5)
    ref, boxes = master_reference(client)
    cal = await calibrate(client, 0.0, 2.0, Job(camera_id="c", kind="calibrate"))
    client.state.moves.clear()
    target = target_for(ref, boxes, cal, preset_token="2")  # preset 2 looks somewhere else entirely
    outcome = await align(client, target, Job(camera_id="c", kind="align"))
    assert outcome.status == "no_reference"
    assert not [m for m in client.state.moves if m[0] == "relative"]


async def test_uncalibrated_camera_measures_but_never_moves():
    client = make_sim("uncal", seed=6, preset_error=0.03)
    ref, boxes = master_reference(client)
    client.state.moves.clear()
    outcome = await align(client, target_for(ref, boxes, None, tolerance_px=0.5), Job(camera_id="c", kind="align"))
    assert outcome.status in {"not_calibrated", "aligned"}
    assert not [m for m in client.state.moves if m[0] == "relative"]


TAPO_LIKE = dict(inverted=True, px_per_unit=2930.0, tilt_px_per_unit=700.0, backlash=0.013, tilt_backlash=0.065,
                 refuse_below=0.01, move_noise=0.04)  # measured on a real Tapo (pan 4400 / tilt 1050 px per unit at 1920 wide)


def tapo_error_px(client: SimulatorCameraClient) -> float:
    _, pan, tilt = client.state.presets["1"]
    s = client.state
    return float(np.hypot((s.pose[0] - pan) * s.ppu(0), (s.pose[1] - tilt) * s.ppu(1)))


@pytest.mark.parametrize("seed", [1, 2, 3])
async def test_tapo_like_camera_calibrates_and_aligns(seed):
    """Refuses moves of 0.01 or less (ONVIF InvalidArgVal) and its tilt gears swallow ~0.065 units on reversal."""
    client = make_sim(f"tapo{seed}", seed=seed, **TAPO_LIKE)
    ref, boxes = master_reference(client)
    cal = await calibrate(client, 0.0, 2.0, Job(camera_id="c", kind="calibrate"))
    assert cal.min_command > 0.01  # learned from the camera's own refusals
    assert cal.pan_inverted and cal.tilt_inverted
    assert cal.J[0, 0] == pytest.approx(2930, rel=0.15)
    assert cal.J[1, 1] == pytest.approx(-700, rel=0.15)
    assert cal.backlash[1] == pytest.approx(0.065, abs=0.015)  # big tilt slack measured, not assumed
    assert cal.backlash[0] == pytest.approx(0.013, abs=0.008)

    fresh = SimulatorCameraClient(f"tapo{seed}")  # as after a restart: the limit comes from the calibration
    await fresh.goto_preset("1")
    before = len(fresh.state.moves)
    outcome = await align(fresh, target_for(ref, boxes, cal, tolerance_px=4.0), Job(camera_id="c", kind="align"))
    assert outcome.ok, (outcome.status, outcome.message, outcome.steps)
    assert tapo_error_px(fresh) <= 6.0, (tapo_error_px(fresh), outcome.steps)
    assert not [m for m in fresh.state.moves[before:] if m[0] == "refused"]


async def test_cancel_interrupts_a_slow_picture_wait():
    """Frigate's commands wait for a running correction to stop; a picture that takes seconds must not delay that."""
    import time

    from app.control.jobs import CancelToken, JobCancelled

    class SlowCamera:
        async def snapshot(self):
            await asyncio.sleep(5)  # e.g. the video stream is being reopened

    token = CancelToken()
    waiter = asyncio.ensure_future(settle.wait_until_still(SlowCamera(), 0.0, 10.0, token))
    await asyncio.sleep(0.05)
    started = time.monotonic()
    token.cancel("Frigate requested another preset")
    with pytest.raises(JobCancelled):
        await waiter
    assert time.monotonic() - started < 0.2


async def test_whole_step_camera_does_not_round_a_small_error_up_to_a_step(monkeypatch):
    # Seen on a camera whose smallest move is about 78 px: a 5 px pan error was rounded up to one step on the
    # pan axis while tilt was corrected, which left the view 72 px off in pan.
    client = make_sim("quantum-align", seed=3, move_noise=0.0, backlash=0.0)
    ref, boxes = master_reference(client)
    cal = await calibrate(client, 0.0, 2.0, Job(camera_id="q", kind="calibrate"))
    step = 0.04  # about 56 px at 1400 px per unit
    client.move_quantum = step
    cal.min_step = [step, step]
    _, pan, tilt = client.state.presets["1"]
    client.state.pose = [pan + 0.003, tilt + step]  # about 4 px off in pan, one whole step off in tilt
    sent = []
    original = client.relative_move

    async def recording(p, t):
        sent.append((p, t))
        return await original(p, t)

    monkeypatch.setattr(client, "relative_move", recording)
    outcome = await align(client, target_for(ref, boxes, cal, tolerance_px=6.0), Job(camera_id="q", kind="align"),
                          skip_goto=True)
    assert sent, outcome.steps
    assert all(p == 0 for p, _ in sent), sent  # the 4 px pan error is left alone
    assert true_error_px(client) <= 10.0, (true_error_px(client), outcome.steps)


async def test_whole_step_camera_leaves_an_error_below_half_a_step_alone():
    client = make_sim("quantum-small", seed=3, move_noise=0.0, backlash=0.0)
    ref, boxes = master_reference(client)
    cal = await calibrate(client, 0.0, 2.0, Job(camera_id="q2", kind="calibrate"))
    step = 0.04
    client.move_quantum = step
    cal.min_step = [step, step]
    _, pan, tilt = client.state.presets["1"]
    client.state.pose = [pan, tilt + 0.012]  # about 17 px off, a third of a step
    outcome = await align(client, target_for(ref, boxes, cal, tolerance_px=6.0), Job(camera_id="q2", kind="align"),
                          skip_goto=True)
    assert outcome.status == "improved" and outcome.corrections == 0, (outcome.status, outcome.message)
    assert "left as it is" in outcome.message


def test_match_best_tries_the_sample_of_the_frames_lighting_state_first(monkeypatch):
    from app.control import aligner

    client = make_sim("order", seed=11)
    day_ref, boxes = master_reference(client, "day")
    client.state.lighting = "night_ir"
    ir_image = client.render()
    ir_ref = RefData("ir", "Night (infrared)", ir_image, structure(ir_image), np.zeros(2), describe(ir_image), False)
    tried = []
    original = aligner.match_reference

    def recording(target, ref, frame, cur_s=None):
        tried.append(ref.id)
        return original(target, ref, frame, cur_s)

    monkeypatch.setattr(aligner, "match_reference", recording)
    match, _ = aligner.match_best(target_for(day_ref, boxes, None, refs=[day_ref, ir_ref]), ir_image)
    assert tried[0] == "ir"
    assert match is not None and match.ref.id == "ir"


async def test_a_lighting_state_without_a_sample_gets_a_suggestion(monkeypatch):
    """Even when the day sample matched an IR frame well, the IR slot is empty, so a suggestion is saved."""
    from types import SimpleNamespace

    from app.control import service as service_module
    from app.control.aligner import AlignOutcome, Match
    from app.vision.matcher import Measurement

    client = make_sim("suggest", seed=11)
    day_ref, _ = master_reference(client, "day")
    client.state.lighting = "night_ir"
    ir_frame = client.render()
    measurement = Measurement(ok=True, dx=0.0, dy=0.0, confidence=0.95, method="landmarks", reason="")
    outcome = AlignOutcome(True, "aligned", "ok", final_frame=ir_frame, final_match=Match(day_ref, measurement, np.zeros(2)),
                           confidence=0.95)
    day = SimpleNamespace(status="active", lighting=day_ref.lighting)
    preset = SimpleNamespace(id="p", camera_id="c", name="Front", references=[day])
    saved = []
    monkeypatch.setattr(service_module, "save_reference", lambda db, p, frame, stable, offset, status: saved.append(status))
    monkeypatch.setattr(service_module, "record_event", lambda *args, **kwargs: None)

    async def pair(client, cancel=None):
        return ir_frame, ir_frame

    monkeypatch.setattr(service_module, "capture_pair", pair)
    svc = service_module.AlignmentService(credentials=None, jobs=None)
    job = Job(camera_id="c", kind="align")
    await svc._maybe_suggest_reference(None, client, preset, outcome, job)
    assert saved == ["suggested"]

    # A second IR suggestion is not added while one waits for review.
    pending = SimpleNamespace(status="suggested", lighting=describe(ir_frame))
    preset.references.append(pending)
    saved.clear()
    await svc._maybe_suggest_reference(None, client, preset, outcome, job)
    assert saved == []


def test_align_event_details_carry_the_lighting_states():
    from app.control.aligner import AlignOutcome, Match
    from app.control.service import lighting_details
    from app.vision.matcher import Measurement

    client = make_sim("details", seed=11)
    day_ref, _ = master_reference(client, "day")
    client.state.lighting = "night_ir"
    frame = client.render()
    measurement = Measurement(ok=True, dx=0.0, dy=0.0, confidence=0.9, method="landmarks", reason="")
    outcome = AlignOutcome(True, "aligned", "ok", final_frame=frame, final_match=Match(day_ref, measurement, np.zeros(2)))
    assert lighting_details(outcome) == {"lighting_state": "night_ir", "reference_state": "day"}
    assert lighting_details(AlignOutcome(False, "not_configured", "none")) == {}
