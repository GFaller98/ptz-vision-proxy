from dataclasses import dataclass
from typing import Protocol

import numpy as np


class CameraCommandError(RuntimeError):
    """The camera answered a command with an ONVIF fault."""


class MoveTooSmall(CameraCommandError):
    """The camera refused a relative move as too small. Drivers raise it when their camera rejects small moves."""


@dataclass(frozen=True)
class CameraPresetInfo:
    token: str
    name: str


@dataclass(frozen=True)
class Capabilities:
    """What a client can do. A client that emulates a move (for example RelativeMove through timed
    ContinuousMove) reports it as supported; DriverCapabilities says whether it is native.
    """

    relative_move: bool = False
    continuous_move: bool = False
    absolute_move: bool = False
    status: bool = False

    def as_dict(self) -> dict:
        return {
            "relative_move": self.relative_move,
            "continuous_move": self.continuous_move,
            "absolute_move": self.absolute_move,
            "status": self.status,
        }


class CameraClient(Protocol):
    """Everything the app needs from a PTZ camera. Pan/tilt values are in ONVIF generic units.

    relative_move may raise MoveTooSmall; use app.control.motion.move_by, which handles that.
    """

    min_command: float  # smallest relative move known to be accepted (learned at runtime; 0 = no limit seen)
    motion_latency: float  # seconds before a move shows in the pictures (set per driver; 0 for the simulator)

    async def discover(self) -> tuple[str, Capabilities, list[CameraPresetInfo]]: ...
    async def goto_preset(self, token: str) -> None: ...
    async def relative_move(self, pan: float, tilt: float) -> None: ...
    async def continuous_move(self, pan_velocity: float, tilt_velocity: float) -> None: ...
    async def stop(self) -> None: ...
    async def snapshot(self) -> np.ndarray: ...
