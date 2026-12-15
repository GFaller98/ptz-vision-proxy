"""What a camera driver is: metadata, capabilities, a client factory and optional ONVIF proxy hooks.

One driver covers one vendor/model family. The client talks to the camera for the control layer;
the proxy hooks let the driver adjust what Frigate's ONVIF requests do on their way to the camera.
"""

from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass
from typing import Literal

from fastapi import Response

from app.camera.base import CameraClient, CameraPresetInfo
from app.camera.onvif.soap import SoapRequest


@dataclass(frozen=True)
class DriverInfo:
    id: str  # stored in Camera.adapter_type; keep it at 20 characters or less (the column is String(20))
    vendor: str
    model: str
    label: str  # shown to the user
    default_onvif_port: int | None  # None when the driver does not talk ONVIF
    needs_connection: bool = True  # False: no host, credentials or stream to fill in
    simulated: bool = False  # only offered when ENABLE_SIMULATION is set

    def as_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class DriverCapabilities:
    """What the camera can do. The app reads motion_latency, nudge_fallback, presets, min_offset_fraction,
    min_backlash and settle_min_seconds; the other fields describe the camera for /api/drivers.
    """

    relative_move_native: bool  # False: the client emulates RelativeMove (for example with timed ContinuousMove)
    presets: Literal["native", "virtual"]  # virtual: stored by the app, the camera has none
    status_reliable: bool  # GetStatus reports a real position
    stop_supported: bool  # the camera handles Stop without dropping the connection
    motion_latency: float  # seconds before a move shows in the pictures
    nudge_fallback: float  # tap nudge size in ONVIF units while the camera is not calibrated
    move_quantum: float = 0.0  # smallest move the camera can make at all, in the client's units (0 = no limit)
    # Alignment's search range and safety limit never go below this fraction of the frame width. Cameras that
    # recall presets open loop land further off than a native preset recall, so they set it above the default.
    min_offset_fraction: float = 0.0
    # Gear slack per axis (pan, tilt) in the client's units that the camera is known to have. Calibration uses
    # the larger of this and what it measures, for cameras where the measurement can miss it.
    min_backlash: tuple[float, float] = (0.0, 0.0)
    # Settle: minimum wait for a new camera of this model, in seconds. None: the app's default (0.8 s).
    settle_min_seconds: float | None = None

    def as_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class ConnectionSettings:
    """How to reach a camera, with secrets already decrypted."""

    host: str = ""
    port: int = 0
    username: str = ""
    password: str = ""
    stream_url: str = ""
    snapshot_url: str = ""
    profile_token: str | None = None


@dataclass
class ProxyContext:
    """What the proxy hands to a driver's hooks for one request."""

    camera: object  # app.models.Camera, detached from its session: read columns only, not relationships
    proxy_base: str
    client: Callable[[], CameraClient]  # the camera's shared client from the registry
    forward: Callable[[SoapRequest], Awaitable[Response]]  # the proxy's normal forward path, intercept included
    presets: Callable[[], list[CameraPresetInfo]]  # the camera's presets as stored in the database


class ProxyHooks:
    """Hook points in the ONVIF proxy. The defaults change nothing: every request takes the normal path.

    Hooks that return None mean "use the normal path". intercept runs inside the proxy's forward step,
    after manual-control requests have cancelled any running alignment, so it must not call
    ctx.forward with the same request.
    """

    async def intercept(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        """Answer a request without sending it to the camera."""
        return None

    def rewrite_request(self, ctx: ProxyContext, request: SoapRequest) -> SoapRequest:
        """Change a request just before it is sent to the camera."""
        return request

    def rewrite_response(self, ctx: ProxyContext, operation: str, content: bytes) -> bytes:
        """Change an XML answer from the camera (after its addresses point at the proxy)."""
        return content

    async def continuous_move(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        """Start a ContinuousMove that Frigate sent (a held arrow, not a tap turned into a nudge)."""
        return None

    async def stop(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        """Handle a Stop that is not the end of a tap."""
        return None

    def upstream_error(self, ctx: ProxyContext, request: SoapRequest, error: Exception) -> Response | None:
        """Answer a request the camera did not answer (connection refused, dropped or timed out).

        None lets the proxy reply with a plain 502.
        """
        return None

    async def goto_preset(self, ctx: ProxyContext, request: SoapRequest) -> tuple[Response, bool] | None:
        """Handle GotoPreset. Return (answer, camera_moved).

        camera_moved=False leaves the move to the proxy: alignment recalls the preset, or, when the
        preset has no alignment set up, the proxy calls the client's goto_preset.
        """
        return None


class CameraDriver:
    """Base class for drivers. Subclasses set info and capabilities and build the client."""

    info: DriverInfo
    capabilities: DriverCapabilities
    proxy: ProxyHooks = ProxyHooks()

    def create_client(self, camera_id: str, connection: ConnectionSettings, *,
                      persistent_stream: bool = True) -> CameraClient:
        raise NotImplementedError

    def as_dict(self) -> dict:
        return {**self.info.as_dict(), "capabilities": self.capabilities.as_dict()}
