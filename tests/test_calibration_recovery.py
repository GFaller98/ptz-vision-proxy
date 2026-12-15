"""Calibration near an end stop, with a picture delay that varies, and its way back after a failure or a cancel."""

import numpy as np
import pytest

from app.camera.base import CameraCommandError
from app.camera.simulator import SimulatorCameraClient
from app.control import motion, settle
from app.control.calibration import calibrate
from app.control.jobs import MANUAL_CONTROL, Job, JobCancelled
from app.control.settle import _small, camera_shift, wait_until_still

PX_PER_UNIT = 1400.0


@pytest.fixture(autouse=True)
def fast_settle(monkeypatch):
    monkeypatch.setattr(settle, "POLL_INTERVAL", 0.0)
    monkeypatch.setattr(motion, "COMPOSITE_PAUSE", 0.0)


def make_sim(camera_id: str, **overrides) -> SimulatorCameraClient:
    SimulatorCameraClient.reset(camera_id, seed=7, **overrides)
    return SimulatorCameraClient(camera_id)


def fail_on_tilt_move(client: SimulatorCameraClient, number: int, action) -> None:
    """Run action(pan, tilt) instead of the number-th tilt move (counting from 1)."""
    original, count = client.relative_move, {"tilt": 0}

    async def relative_move(pan: float, tilt: float) -> None:
        if tilt:
            count["tilt"] += 1
            if count["tilt"] == number:
                return await action(original, pan, tilt)
        return await original(pan, tilt)

    client.relative_move = relative_move


async def test_a_move_that_should_show_is_waited_for_beyond_the_latency():
    client = make_sim("moved-from", picture_delay=0.6, move_noise=0.0, backlash=0.0)
    before = await client.snapshot()
    await client.relative_move(0.04, 0.0)
    frame = await wait_until_still(client, 0.0, 3.0, moved_from=before)  # the simulator's own latency is 0
    assert camera_shift(_small(before), _small(frame)) > 5

    before = frame
    frame = await wait_until_still(client, 0.0, 3.0, moved_from=before, motion_wait=0.2)  # nothing was sent
    assert camera_shift(_small(before), _small(frame)) < settle.MOVING_SHIFT_PX


async def test_calibration_near_the_upper_tilt_stop_measures_the_other_way():
    # Parked one probe below the end of the tilt range, as two real cameras were.
    client = make_sim("stop", inverted=True, tilt_limits=(-0.3, 0.02))
    job = Job(camera_id="stop", kind="calibrate")
    cal = await calibrate(client, 0.0, 2.0, job)
    assert cal.J[0, 0] == pytest.approx(PX_PER_UNIT, rel=0.15)
    assert cal.J[1, 1] == pytest.approx(-PX_PER_UNIT, rel=0.15)
    assert any("end of its range" in e["text"] and e["level"] == "warning" for e in job.log)
    assert np.abs(client.state.pose).max() <= 0.01  # back where it started, within half a probe


async def test_calibration_copes_with_a_picture_delay_that_varies_from_move_to_move():
    # The latency move shows after 0.3 s, so about 0.4 s is used, but every other move takes 0.9 s to show.
    client = make_sim("jitter", inverted=True, delay_script=[0.3, 0.9])
    cal = await calibrate(client, 0.0, 3.0, Job(camera_id="jitter", kind="calibrate"))
    assert cal.motion_latency < 0.9
    assert cal.J[0, 0] == pytest.approx(PX_PER_UNIT, rel=0.15)
    assert cal.J[1, 1] == pytest.approx(-PX_PER_UNIT, rel=0.15)
    assert np.abs(client.state.pose).max() <= 0.01


async def test_a_failed_calibration_still_moves_the_camera_back():
    client = make_sim("broken", inverted=True)

    async def fail(original, pan, tilt):
        raise CameraCommandError("the camera stopped answering")

    fail_on_tilt_move(client, 10, fail)  # during the gear slack measurement
    job = Job(camera_id="broken", kind="calibrate")
    with pytest.raises(CameraCommandError, match="stopped answering"):  # the original error, not one from the return
        await calibrate(client, 0.0, 2.0, job)
    assert np.abs(client.state.pose).max() <= 0.01


async def test_a_cancelled_calibration_moves_the_camera_back():
    client = make_sim("cancel", inverted=True, move_noise=0.0, backlash=0.0)
    job = Job(camera_id="cancel", kind="calibrate")

    async def cancel(original, pan, tilt):
        await original(pan, tilt)
        job.cancel_token.cancel("stopped from the web page")

    fail_on_tilt_move(client, 6, cancel)  # the move is made, the cancel comes while its picture is awaited
    with pytest.raises(JobCancelled):
        await calibrate(client, 0.0, 2.0, job)
    assert np.abs(client.state.pose).max() <= 0.002  # under 3 px


def track_pose(client: SimulatorCameraClient) -> None:
    """Give the simulator a dead-reckoned position like a Gwell A28b's: the sum of every move sent, including
    the ones that push against an end stop."""
    original = client.relative_move
    client.pose = [0.0, 0.0]

    async def relative_move(pan: float, tilt: float) -> None:
        await original(pan, tilt)
        client.pose = [client.pose[0] + pan, client.pose[1] + tilt]

    def set_pose(pan: float, tilt: float) -> None:
        client.pose = [pan, tilt]

    client.relative_move = relative_move
    client.set_pose = set_pose


@pytest.mark.parametrize("failing_move", [4, 5])
async def test_a_calibration_failing_while_taking_up_slack_still_comes_back(failing_move):
    # The field failure happened in this phase: some probes have moved the picture, none has been measured
    # yet, and the move back reverses into 0.05 units of slack.
    client = make_sim(f"search-{failing_move}", inverted=True, tilt_backlash=0.05, move_noise=0.0)

    async def fail(original, pan, tilt):
        raise CameraCommandError("the camera stopped answering")

    fail_on_tilt_move(client, failing_move, fail)
    with pytest.raises(CameraCommandError):
        await calibrate(client, 0.0, 2.0, Job(camera_id=f"search-{failing_move}", kind="calibrate"))
    assert abs(client.state.pose[1]) <= 0.005


async def test_gear_slack_that_looks_like_an_end_stop_is_retraced_the_other_way():
    # 0.12 units of tilt slack, engaged the other way: the + probes show nothing for longer than an end stop
    # needs, and driving back has to retrace them before the picture moves.
    client = make_sim("big-slack", inverted=True, tilt_backlash=0.12)
    cal = await calibrate(client, 0.0, 2.0, Job(camera_id="big-slack", kind="calibrate"))
    assert cal.J[1, 1] == pytest.approx(-PX_PER_UNIT, rel=0.15)
    assert cal.backlash[1] == pytest.approx(0.12, abs=0.03)
    assert abs(client.state.pose[1]) <= 0.01


async def test_a_dead_reckoned_position_is_put_right_after_pushing_against_an_end_stop():
    client = make_sim("reckoned", inverted=True, tilt_limits=(-0.3, 0.02))
    track_pose(client)
    await calibrate(client, 0.0, 2.0, Job(camera_id="reckoned", kind="calibrate"))
    assert np.abs(client.state.pose).max() <= 0.01
    assert np.abs(client.pose).max() <= 0.01  # saved views are positions it stores: they must still match


async def test_a_cancel_for_manual_control_sends_no_move_back_but_keeps_the_position_right():
    client = make_sim("handover", inverted=True, move_noise=0.0, backlash=0.0)
    track_pose(client)
    job = Job(camera_id="handover", kind="calibrate")
    sent = {}

    async def cancel(original, pan, tilt):
        await original(pan, tilt)
        sent["moves"] = len(client.state.moves)
        job.cancel_token.cancel(MANUAL_CONTROL)

    fail_on_tilt_move(client, 6, cancel)
    with pytest.raises(JobCancelled):
        await calibrate(client, 0.0, 2.0, job)
    assert len(client.state.moves) == sent["moves"]  # Frigate moves the camera now, not calibration
    assert client.state.pose[1] != pytest.approx(0.0, abs=0.01)
    assert client.pose == pytest.approx(client.state.pose, abs=0.002)


async def test_alignment_waits_for_a_late_picture_after_each_correction():
    # Pictures arrive 0.3 s or 0.9 s after a move, while the latency learnt by calibration is below 0.9 s.
    # A correction measured on a picture from before it would look like it did nothing.
    from app.control.aligner import align
    from tests.test_control import master_reference, target_for, true_error_px

    client = make_sim("late-align", inverted=True, delay_script=[0.3, 0.9], move_noise=0.0, backlash=0.0)
    ref, boxes = master_reference(client)
    cal = await calibrate(client, 0.0, 3.0, Job(camera_id="late-align", kind="calibrate"))
    assert client.motion_latency < 0.9
    _, pan, tilt = client.state.presets["1"]
    client.state.pose = [pan + 0.03, tilt - 0.02]  # about 42 px and 28 px off
    outcome = await align(client, target_for(ref, boxes, cal, tolerance_px=4.0, settle_timeout=3.0),
                          Job(camera_id="late-align", kind="align"), skip_goto=True)
    assert outcome.status in {"aligned", "improved"}, (outcome.status, outcome.message, outcome.steps)
    assert true_error_px(client) <= 6.0, (true_error_px(client), outcome.steps)
