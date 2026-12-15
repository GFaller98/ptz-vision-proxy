"""One long-lived client per camera, rebuilt when the camera's settings change."""

from app.camera.base import CameraClient
from app.camera.drivers import get_driver, resolve_driver_id
from app.camera.drivers.base import ConnectionSettings
from app.core.credentials import CredentialService
from app.models import Camera

_clients: dict[str, tuple[tuple, CameraClient]] = {}


def _fingerprint(camera: Camera) -> tuple:
    return (
        resolve_driver_id(camera.adapter_type), camera.onvif_host, camera.onvif_port, camera.onvif_username,
        camera.onvif_password_enc, camera.stream_url_enc, camera.snapshot_url_enc, camera.profile_token,
    )


def get_client(camera: Camera, credentials: CredentialService) -> CameraClient:
    key = _fingerprint(camera)
    cached = _clients.get(camera.id)
    if cached and cached[0] == key:
        return cached[1]
    if cached:
        _close(cached[1])  # connection details changed: let go of the old picture stream
    driver = get_driver(camera.adapter_type)
    connection = ConnectionSettings()
    if driver.info.needs_connection:
        connection = ConnectionSettings(
            host=camera.onvif_host,
            port=camera.onvif_port,
            username=camera.onvif_username,
            password=credentials.decrypt(camera.onvif_password_enc),
            stream_url=credentials.decrypt(camera.stream_url_enc),
            snapshot_url=credentials.decrypt(camera.snapshot_url_enc),
            profile_token=camera.profile_token,
        )
    client = driver.create_client(camera.id, connection)
    apply_calibration(client, camera.calibration)
    _clients[camera.id] = (key, client)
    return client


def apply_calibration(client: CameraClient, calibration: dict | None) -> None:
    """Use the motion latency calibration measured instead of the driver's value.

    Only new clients need this: calibration runs on the cached client and sets the value there itself.
    Setting it on every get_client call would undo that while a calibration is running.
    """
    latency = (calibration or {}).get("motion_latency")
    if latency is not None:
        client.motion_latency = float(latency)


def forget_client(camera_id: str) -> None:
    cached = _clients.pop(camera_id, None)
    if cached:
        _close(cached[1])


def _close(client) -> None:
    close = getattr(client, "close", None)
    if callable(close):
        close()
