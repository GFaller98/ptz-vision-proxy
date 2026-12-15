from app.camera.base import CameraClient
from app.camera.drivers.base import CameraDriver, ConnectionSettings, DriverCapabilities, DriverInfo
from app.camera.drivers.simulation.client import SimulatorCameraClient
from app.camera.drivers.simulation.proxy import SimulationProxyHooks


class SimulationDriver(CameraDriver):
    info = DriverInfo(id="simulation", vendor="Built-in", model="Simulator", label="Simulated camera",
                      default_onvif_port=None, needs_connection=False, simulated=True)
    capabilities = DriverCapabilities(
        relative_move_native=True,
        presets="native",
        status_reliable=True,
        stop_supported=True,
        motion_latency=0.0,
        nudge_fallback=0.01,
    )
    proxy = SimulationProxyHooks()

    def create_client(self, camera_id: str, connection: ConnectionSettings, *,
                      persistent_stream: bool = True) -> CameraClient:
        return SimulatorCameraClient(camera_id)


DRIVER = SimulationDriver()
