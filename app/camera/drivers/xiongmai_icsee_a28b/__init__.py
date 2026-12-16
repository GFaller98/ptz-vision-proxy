"""XiongMai (iCSee) cameras over ONVIF: the dual-lens XM535 sold as iCSee "A28b". Presets live on the camera;
RelativeMove is emulated with ContinuousMove and Stop, because the real one stalls the camera's ONVIF server.
"""

from app.camera.base import CameraClient
from app.camera.drivers.base import CameraDriver, ConnectionSettings, DriverCapabilities, DriverInfo
from app.camera.drivers.xiongmai_icsee_a28b.client import MOTION_LATENCY, XiongMaiCameraClient, pulse_units
from app.camera.drivers.xiongmai_icsee_a28b.proxy import XiongMaiProxyHooks


class XiongMaiDriver(CameraDriver):
    info = DriverInfo(id="xiongmai_icsee_a28b", vendor="XiongMai (iCSee)", model="A28b",
                      label="XiongMai iCSee A28b (ONVIF)", default_onvif_port=8899)
    capabilities = DriverCapabilities(
        relative_move_native=False,
        presets="native",
        status_reliable=False,
        stop_supported=True,
        motion_latency=MOTION_LATENCY,
        nudge_fallback=2 * pulse_units(),
        move_quantum=pulse_units(),
    )
    proxy = XiongMaiProxyHooks()

    def create_client(self, camera_id: str, connection: ConnectionSettings, *,
                      persistent_stream: bool = True) -> CameraClient:
        return XiongMaiCameraClient(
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


DRIVER = XiongMaiDriver()
