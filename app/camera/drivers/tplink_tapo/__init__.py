from app.camera.base import CameraClient
from app.camera.drivers.base import CameraDriver, ConnectionSettings, DriverCapabilities, DriverInfo
from app.camera.drivers.tplink_tapo.client import MOTION_LATENCY, TapoCameraClient


class TapoDriver(CameraDriver):
    info = DriverInfo(id="tplink_tapo", vendor="TP-Link", model="Tapo", label="TP-Link Tapo (ONVIF)",
                      default_onvif_port=2020)
    capabilities = DriverCapabilities(
        relative_move_native=True,
        presets="native",
        status_reliable=True,
        stop_supported=True,
        motion_latency=MOTION_LATENCY,
        nudge_fallback=0.01,
    )

    def create_client(self, camera_id: str, connection: ConnectionSettings, *,
                      persistent_stream: bool = True) -> CameraClient:
        return TapoCameraClient(
            host=connection.host,
            port=connection.port,
            username=connection.username,
            password=connection.password,
            stream_url=connection.stream_url,
            snapshot_url=connection.snapshot_url,
            profile_token=connection.profile_token,
            persistent_stream=persistent_stream,
            motion_latency=self.capabilities.motion_latency,
        )


DRIVER = TapoDriver()
