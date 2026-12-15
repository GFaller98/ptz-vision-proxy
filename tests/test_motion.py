import pytest

from app.camera.base import CameraCommandError, MoveTooSmall
from app.camera.simulator import SimulatorCameraClient
from app.control import motion
from app.control.motion import move_by


@pytest.fixture(autouse=True)
def no_pause(monkeypatch):
    monkeypatch.setattr(motion, "COMPOSITE_PAUSE", 0.0)


def sim(camera_id, **overrides):
    SimulatorCameraClient.reset(camera_id, move_noise=0.0, backlash=0.0, min_step=0.0, **overrides)
    client = SimulatorCameraClient(camera_id)
    client.state.pose = [0.0, 0.0]
    return client


async def test_small_move_on_a_tapo_like_camera_becomes_two_accepted_moves():
    client = sim("m1", refuse_below=0.01)
    sent = await move_by(client, 0.004, -0.001)
    assert sent == 2
    assert client.state.pose == pytest.approx([0.004, -0.001], abs=1e-9)  # net effect is exactly the wanted move
    accepted = [m for m in client.state.moves if m[0] == "relative"]
    assert all(max(abs(m[1]), abs(m[2])) > 0.01 for m in accepted)
    assert accepted[-1][1] > 0  # final approach in the direction of the correction
    assert client.min_command > 0.01


async def test_large_moves_go_straight_through_and_a_camera_without_limit_learns_nothing():
    client = sim("m2")
    assert await move_by(client, 0.003, 0.0) == 1
    assert client.min_command == 0.0
    limited = sim("m3", refuse_below=0.01)
    assert await move_by(limited, 0.05, 0.0) == 1
    assert [m[0] for m in limited.state.moves] == ["relative"]


async def test_a_refusal_that_is_not_about_size_is_reported():
    client = sim("m4", refuse_below=10.0)  # refuses everything
    with pytest.raises(MoveTooSmall, match="not about the move size"):
        await move_by(client, 0.02, 0.0)


async def test_zero_move_sends_nothing():
    client = sim("m5", refuse_below=0.01)
    assert await move_by(client, 0.0, 0.0) == 0
    assert client.state.moves == []


def test_onvif_fault_text_is_readable():
    from app.camera.onvif_client import _fault_reason

    class QName:
        localname = "InvalidArgVal"

    class Fault:
        code, message, subcodes = "SOAP-ENV:Sender", "", [QName()]

    assert _fault_reason(Fault()) == "InvalidArgVal"
    assert issubclass(MoveTooSmall, CameraCommandError)
