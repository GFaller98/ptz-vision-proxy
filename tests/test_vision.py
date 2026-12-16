import numpy as np
import pytest

from app.camera.simulator import SimulatorCameraClient
from app.vision import landmarks as lm
from app.vision.imaging import structure
from app.vision.lighting import describe
from app.vision.matcher import LandmarkBox, measure


def sim(camera_id="vision", **overrides):
    overrides.setdefault("move_noise", 0.0)
    overrides.setdefault("backlash", 0.0)
    SimulatorCameraClient.reset(camera_id, **overrides)
    return SimulatorCameraClient(camera_id)


def frame_at(client, pan, tilt, lighting="day"):
    client.state.pose = [pan, tilt]
    client.state.lighting = lighting
    return client.render()


@pytest.mark.parametrize("inverted", [False, True])
def test_simulator_physics_and_whole_image_measurement(inverted):
    client = sim(inverted=inverted)
    reference = frame_at(client, 0.0, 0.0)
    current = frame_at(client, 0.02, 0.01)  # pan right, tilt up
    result = measure(reference, current, [])
    sign = -1 if inverted else 1
    # Upright: panning right moves content LEFT; tilting up moves content DOWN.
    assert result.ok
    assert result.dx == pytest.approx(-sign * 0.02 * 1400, abs=1.5)
    assert result.dy == pytest.approx(sign * 0.01 * 1400, abs=1.5)


def test_landmarks_measure_accurately_across_lighting():
    client = sim(inverted=True)
    reference = frame_at(client, 0.0, 0.0, "day")
    s = structure(reference)
    picks = lm.suggest(s, count=3)
    assert len(picks) == 3
    boxes = [LandmarkBox(str(i), c.x, c.y, c.w, c.h) for i, c in enumerate(picks)]
    for lighting in ("day", "night_color", "night_ir"):
        current = frame_at(client, 0.03, -0.015, lighting)
        result = measure((reference, s), current, boxes)
        assert result.ok, (lighting, result.summary())
        assert result.dx == pytest.approx(0.03 * 1400, abs=2.0), lighting
        assert result.dy == pytest.approx(0.015 * 1400, abs=2.0), lighting


def test_click_on_plain_fence_grows_or_is_rejected_but_post_is_good():
    client = sim(inverted=False)
    reference = frame_at(client, 0.0, 0.0)
    s = structure(reference)
    h, w = s.shape
    # The fence band occupies world rows 0.42..0.62 of the world -> find a fence-only column in view.
    row = 0.5
    fence = lm.auto_region(s, 0.35, row)
    assert fence.badge in {"yellow", "red"} or fence.w > lm.SIZES[0] / w + 1e-6
    clock = lm.auto_region(s, 0.08, 0.04, overlay_cells=[0, 1, 2])
    assert clock.badge == "red" and "clock" in clock.reason


def test_unrelated_view_is_not_trusted():
    client = sim()
    reference = frame_at(client, 0.0, 0.0)
    elsewhere = frame_at(client, 0.6, 0.0)
    s = structure(reference)
    boxes = [LandmarkBox(str(i), c.x, c.y, c.w, c.h) for i, c in enumerate(lm.suggest(s, count=3))]
    assert not measure((reference, s), elsewhere, boxes).ok


def test_lighting_labels():
    client = sim()
    assert describe(frame_at(client, 0, 0, "day"))["label"] == "Daylight"
    assert describe(frame_at(client, 0, 0, "night_ir"))["infrared"] is True
    assert describe(frame_at(client, 0, 0, "night_color"))["label"] == "Night (lamps)"
    assert np.isfinite(describe(frame_at(client, 0, 0, "day"))["brightness"])


def test_moving_leaves_are_rejected_with_a_stability_frame():
    from app.camera.simulator import VIEW_H, VIEW_W, WORLD_H, WORLD_W, tree_rects

    client = sim(inverted=False)
    first, second = frame_at(client, 0, 0), frame_at(client, 0, 0)
    s1, s2 = structure(first), structure(second)
    left, top = (WORLD_W - VIEW_W) / 2, (WORLD_H - VIEW_H) / 2
    centres = [((tx - left + tw / 2) / VIEW_W, (ty - top + th / 3) / VIEW_H) for tx, ty, tw, th in tree_rects(7)]
    centres = [(x, y) for x, y in centres if 0.1 < x < 0.9 and 0.1 < y < 0.9]
    assert centres, "seed 7 should put a tree in view"
    leaves = lm.auto_region(s1, *centres[0], s_stable=s2)
    assert leaves.badge == "red" and "moment" in leaves.reason
    for pick in lm.suggest(s1, 3, s_stable=s2):
        assert pick.stability >= 0.75


def test_two_landmarks_that_disagree_are_reported_not_crashing(monkeypatch):
    # Two good landmarks far apart put the median between them, so neither is an inlier.
    from app.vision import matcher

    client = sim()
    reference = frame_at(client, 0.0, 0.0)
    shifts = iter([(-20.0, 0.0, 0.9, 0.5), (20.0, 0.0, 0.9, 0.5)])
    monkeypatch.setattr(matcher, "find_box", lambda *args, **kwargs: next(shifts))
    boxes = [LandmarkBox("a", 0.2, 0.2, 0.1, 0.1), LandmarkBox("b", 0.7, 0.6, 0.1, 0.1)]
    result = measure(reference, reference, boxes)
    assert not result.ok
    assert result.reason == "landmarks disagree about where the view is"


def test_large_offsets_allow_landmarks_to_spread_like_lens_distortion(monkeypatch):
    # Measured on a wide-angle camera: one step of about 85 px moved five landmarks by -80 to -86 px in x and
    # -12 to +6 px in y. A fixed 3 px agreement rejected that as "landmarks disagree".
    from app.vision import matcher

    client = sim()
    reference = frame_at(client, 0.0, 0.0)
    shifts = iter([(-86.3, 4.9, 0.9, 0.5), (-84.7, 5.9, 0.8, 0.4), (-84.3, -1.0, 0.8, 0.2),
                   (-84.3, -2.2, 0.86, 0.2), (-80.1, -12.0, 0.83, 0.4)])
    monkeypatch.setattr(matcher, "find_box", lambda *args, **kwargs: next(shifts))
    monkeypatch.setattr(matcher, "work_scale", lambda image: 1.0)
    boxes = [LandmarkBox(str(i), 0.1 + 0.15 * i, 0.3, 0.08, 0.12) for i in range(5)]
    result = measure(reference, reference, boxes)
    assert result.ok, result.reason
    assert result.dx == pytest.approx(-84, abs=3)


def test_small_offsets_keep_the_strict_agreement():
    from app.vision.matcher import AGREE_PX, agree_px

    assert agree_px(0.0) == AGREE_PX
    assert agree_px(10.0) < AGREE_PX + 2


def test_lighting_states_for_the_three_simulator_modes():
    client = sim()
    for mode in ("day", "night_color", "night_ir"):
        lighting = describe(frame_at(client, 0, 0, mode))
        assert lighting["state"] == mode
        assert lighting["borderline"] is False


def test_borderline_near_the_thresholds():
    from app.vision.lighting import NIGHT_BRIGHTNESS

    def grey_with(value: int, saturation: int) -> np.ndarray:
        import cv2

        hsv = np.zeros((180, 320, 3), np.uint8)
        hsv[..., 0], hsv[..., 1], hsv[..., 2] = 60, saturation, value
        return cv2.cvtColor(hsv, cv2.COLOR_HSV2BGR)

    dusk = describe(grey_with(int(NIGHT_BRIGHTNESS) + 3, 120))
    assert dusk["state"] == "day" and dusk["borderline"] is True
    clear = describe(grey_with(200, 120))
    assert clear["state"] == "day" and clear["borderline"] is False
    washed_out = describe(grey_with(200, 13))
    assert washed_out["borderline"] is True


def test_state_of_handles_legacy_and_manual_descriptions():
    from app.vision.lighting import similarity, state_of, with_state

    assert state_of({"brightness": 140.0, "saturation": 80.0, "infrared": False, "label": "Daylight"}) == "day"
    assert state_of({"brightness": 60.0, "saturation": 80.0, "infrared": False, "label": "Night (lamps)"}) == "night_color"
    assert state_of({"brightness": 160.0, "saturation": 3.0, "infrared": True, "label": "Night (infrared)"}) == "night_ir"
    assert state_of({}) == "day" and state_of(None) == "day"
    manual = with_state({"brightness": 140.0, "infrared": False}, "night_color")
    assert state_of(manual) == "night_color" and manual["state_source"] == "manual"
    a = {"brightness": 100.0, "infrared": False, "state": "day"}
    assert similarity(a, {"brightness": 120.0, "infrared": False, "state": "day"}) == 1.0
    assert similarity(a, {"brightness": 140.0, "infrared": False, "state": "day"}) < 1.0


def test_grading_a_user_box_keeps_its_size_and_uses_the_click_rules():
    client = sim(inverted=False)
    first, second = frame_at(client, 0, 0), frame_at(client, 0, 0)
    s = structure(first)
    pick = lm.suggest(s, 1)[0]
    graded = lm.grade_box(s, (pick.x, pick.y, pick.w, pick.h), s_stable=structure(second))
    assert graded.badge == "green"
    assert graded.w == pytest.approx(pick.w, abs=0.01) and graded.h == pytest.approx(pick.h, abs=0.01)
    clock = lm.grade_box(s, (0.0, 0.0, 0.1, 0.08), overlay_cells=[0, 1, 2])
    assert clock.badge == "red" and "clock" in clock.reason
    ignored = lm.grade_box(s, (pick.x, pick.y, pick.w, pick.h), ignore_cells=list(range(144)))
    assert ignored.badge == "red" and "ignored" in ignored.reason


@pytest.mark.parametrize("box, pan", [
    (LandmarkBox("top", 0.4, -0.025, 0.2, 0.3), 0.004),  # a saved view's offset pushed it above the frame
    (LandmarkBox("left", -0.03, 0.4, 0.2, 0.3), -0.004),
    (LandmarkBox("right", 0.85, 0.4, 0.2, 0.3), 0.004),
    (LandmarkBox("bottom", 0.4, 0.8, 0.2, 0.3), 0.004),
])
def test_landmark_box_partly_outside_the_frame_is_clipped(box, pan):
    # Pan so the box's content moves away from the edge it crosses and stays in view.
    client = sim(inverted=False)
    reference = frame_at(client, 0.0, 0.0)
    current = frame_at(client, pan, 0.0)
    hit = measure(reference, current, [box]).hits[0]
    assert hit.ok
    assert hit.dx == pytest.approx(-pan * 1400, abs=1.5)
    assert hit.dy == pytest.approx(0.0, abs=1.5)


def test_landmark_box_fully_outside_the_frame_is_skipped():
    client = sim()
    reference = frame_at(client, 0.0, 0.0)
    result = measure(reference, reference, [LandmarkBox("gone", 1.07, 0.2, 0.09, 0.13)])
    assert not result.ok
    assert not result.hits[0].ok
