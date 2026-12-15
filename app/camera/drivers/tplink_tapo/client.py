"""TP-Link Tapo over ONVIF (tested with the TC40 and C500)."""

from app.camera.base import CameraCommandError, MoveTooSmall
from app.camera.onvif.client import OnvifCameraClient

MOTION_LATENCY = 2.5  # a Tapo shows a move in its stream 1.1–1.8 s after the command


class TapoCameraClient(OnvifCameraClient):
    def __init__(self, *args, motion_latency: float = MOTION_LATENCY, **kwargs) -> None:
        super().__init__(*args, motion_latency=motion_latency, **kwargs)

    def _refusal(self, operation: str, reason: str) -> CameraCommandError:
        # A Tapo answers RelativeMove of 0.01 units or less with an InvalidArgVal fault.
        if operation == "RelativeMove" and "InvalidArgVal" in reason:
            return MoveTooSmall(f"The camera refused the move as too small ({reason})")
        return super()._refusal(operation, reason)
