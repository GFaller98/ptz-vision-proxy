"""Gwell (Yoosee) cameras over their own ONVIF stack: the dual-lens A28b and the single-lens units with the
same firmware family. The app keeps the presets (virtual) and emulates RelativeMove with ContinuousMove.
"""

from sqlalchemy import select

from app.camera.base import CameraClient
from app.camera.drivers.base import CameraDriver, ConnectionSettings, DriverCapabilities, DriverInfo
from app.camera.drivers.gwell_yoosee_a28b.client import MOTION_LATENCY, GwellCameraClient, burst_units
from app.camera.drivers.gwell_yoosee_a28b.proxy import GwellProxyHooks
from app.database import SessionLocal
from app.models import Camera, Preset


def _load_pose(camera_id: str) -> tuple[float, float]:
    db = SessionLocal()
    try:
        camera = db.get(Camera, camera_id)
        return (camera.pose_pan or 0.0, camera.pose_tilt or 0.0) if camera else (0.0, 0.0)
    finally:
        db.close()


def _pose_saver(camera_id: str):
    def save(pan: float, tilt: float) -> None:
        db = SessionLocal()
        try:
            camera = db.get(Camera, camera_id)
            if camera:
                camera.pose_pan, camera.pose_tilt = pan, tilt
                db.commit()
        finally:
            db.close()

    return save


def _preset_poses(camera_id: str):
    def lookup(token: str) -> tuple[float, float] | None:
        db = SessionLocal()
        try:
            preset = db.scalar(select(Preset).where(Preset.camera_id == camera_id, Preset.token == token))
            if not preset or preset.pose_pan is None or preset.pose_tilt is None:
                return None
            return preset.pose_pan, preset.pose_tilt
        finally:
            db.close()

    return lookup


class GwellDriver(CameraDriver):
    info = DriverInfo(id="gwell_yoosee_a28b", vendor="Gwell (Yoosee)", model="A28b",
                      label="Gwell / Yoosee A28b (ONVIF, no presets on the camera)", default_onvif_port=5000)
    capabilities = DriverCapabilities(
        relative_move_native=False,
        presets="virtual",
        status_reliable=False,
        stop_supported=False,
        motion_latency=MOTION_LATENCY,
        nudge_fallback=2 * burst_units(),
        move_quantum=burst_units(),
        min_offset_fraction=0.25,  # an open-loop preset recall lands further off than a native one
    )
    proxy = GwellProxyHooks()
    client_class: type[GwellCameraClient] = GwellCameraClient  # models with another motor timing subclass it

    def create_client(self, camera_id: str, connection: ConnectionSettings, *,
                      persistent_stream: bool = True) -> CameraClient:
        stored = bool(camera_id)  # the connection test builds a client for a camera that is not saved yet
        return self.client_class(
            host=connection.host,
            port=connection.port,
            username=connection.username,
            password=connection.password,
            stream_url=connection.stream_url,
            snapshot_url=connection.snapshot_url,
            profile_token=connection.profile_token,
            persistent_stream=persistent_stream,
            motion_latency=self.capabilities.motion_latency,
            pose=_load_pose(camera_id) if stored else (0.0, 0.0),
            on_pose=_pose_saver(camera_id) if stored else None,
            preset_pose=_preset_poses(camera_id) if stored else None,
        )


DRIVER = GwellDriver()
