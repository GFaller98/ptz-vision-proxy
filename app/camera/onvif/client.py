"""Generic ONVIF camera client. Blocking onvif-zeep calls run in threads.

Vendor quirks live in driver subclasses (see app/camera/drivers/).
"""

import asyncio
import threading

import cv2
import httpx
import numpy as np

from app.camera.base import CameraCommandError, CameraPresetInfo, Capabilities
from app.camera.rtsp import RtspReader, single_frame


def _soap_fault(exc: BaseException):
    """The zeep Fault behind an onvif-zeep error (ONVIFError hides it as 'Unknown error: ')."""
    seen = set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        if type(exc).__name__ == "Fault" and hasattr(exc, "subcodes"):
            return exc
        exc = exc.__cause__ or exc.__context__
    return None


def _fault_reason(fault) -> str:
    codes = [getattr(q, "localname", None) or str(q).rsplit("}", 1)[-1] for q in (getattr(fault, "subcodes", None) or [])]
    message = (getattr(fault, "message", "") or "").strip()
    return ", ".join([c for c in codes if c] + ([message] if message else [])) or str(getattr(fault, "code", "") or "fault")


class OnvifCameraClient:
    def __init__(
        self,
        host: str,
        port: int,
        username: str,
        password: str,
        stream_url: str,
        snapshot_url: str = "",
        profile_token: str | None = None,
        persistent_stream: bool = True,
        motion_latency: float = 2.5,
    ) -> None:
        self.host = host
        self.port = port
        self.username = username
        self.password = password
        self.stream_url = stream_url
        self.snapshot_url = snapshot_url
        self.profile_token = profile_token
        self._lock = threading.Lock()
        self._camera = None
        self._ptz = None
        self._profile = None
        self.min_command = 0.0
        self.motion_latency = motion_latency  # seconds before a move shows in the stream
        self.settled_sharpness: float | None = None
        self.persistent_stream = persistent_stream
        self._rtsp: RtspReader | None = None

    # -- connection -------------------------------------------------------------------------
    def _connect(self) -> None:
        if self._ptz is not None:
            return
        try:
            from onvif import ONVIFCamera
        except ImportError as exc:  # pragma: no cover
            raise RuntimeError("onvif-zeep is not installed") from exc
        # no_cache: the default zeep cache is a SQLite file in ~/.cache, which a read-only container cannot
        # create; the service descriptions ship with the library, so there is nothing worth caching.
        camera = ONVIFCamera(self.host, self.port, self.username, self.password, no_cache=True)
        media = camera.create_media_service()
        profiles = media.GetProfiles() or []
        if not profiles:
            raise RuntimeError("camera exposes no ONVIF media profiles")
        chosen = next((p for p in profiles if str(getattr(p, "token", "")) == self.profile_token), profiles[0])
        self._camera = camera
        self._profile = chosen
        self._ptz = camera.create_ptz_service()

    def _call(self, fn, operation: str = "command"):
        """Run fn() under the client lock.

        A SOAP fault means the camera understood us and said no: report its reason. Any other error
        drops the connection so the next call reconnects.
        """
        with self._lock:
            try:
                self._connect()
                return fn()
            except Exception as exc:
                fault = _soap_fault(exc)
                if fault is None:
                    self._camera = self._ptz = self._profile = None
                    raise
                raise self._refusal(operation, _fault_reason(fault)) from exc

    def _refusal(self, operation: str, reason: str) -> CameraCommandError:
        """The error to raise for a SOAP fault. Drivers override this to map vendor-specific faults."""
        return CameraCommandError(f"The camera refused {operation} ({reason})")

    @property
    def _token(self) -> str:
        return str(self._profile.token)

    # -- PTZ --------------------------------------------------------------------------------
    def _discover_sync(self) -> tuple[str, Capabilities, list[CameraPresetInfo]]:
        def run():
            config = getattr(self._profile, "PTZConfiguration", None)
            presets = self._ptz.GetPresets({"ProfileToken": self._token}) or []
            try:
                self._ptz.GetStatus({"ProfileToken": self._token})
                status = True
            except Exception:
                status = False
            caps = Capabilities(
                relative_move=bool(getattr(config, "DefaultRelativePanTiltTranslationSpace", None)),
                continuous_move=bool(getattr(config, "DefaultContinuousPanTiltVelocitySpace", None)),
                absolute_move=bool(getattr(config, "DefaultAbsolutePantTiltPositionSpace", None))
                or bool(getattr(config, "DefaultAbsolutePanTiltPositionSpace", None)),
                status=status,
            )
            infos = [CameraPresetInfo(str(p.token), str(getattr(p, "Name", None) or p.token)) for p in presets]
            return self._token, caps, infos

        return self._call(run)

    async def discover(self) -> tuple[str, Capabilities, list[CameraPresetInfo]]:
        return await asyncio.to_thread(self._discover_sync)

    async def goto_preset(self, token: str) -> None:
        await asyncio.to_thread(
            self._call, lambda: self._ptz.GotoPreset({"ProfileToken": self._token, "PresetToken": token}), "GotoPreset"
        )

    async def relative_move(self, pan: float, tilt: float) -> None:
        request = {"ProfileToken": None, "Translation": {"PanTilt": {"x": float(pan), "y": float(tilt)}}}

        def run():
            request["ProfileToken"] = self._token
            self._ptz.RelativeMove(request)

        await asyncio.to_thread(self._call, run, "RelativeMove")

    async def continuous_move(self, pan_velocity: float, tilt_velocity: float) -> None:
        def run():
            self._ptz.ContinuousMove(
                {"ProfileToken": self._token, "Velocity": {"PanTilt": {"x": float(pan_velocity), "y": float(tilt_velocity)}}}
            )

        await asyncio.to_thread(self._call, run, "ContinuousMove")

    async def stop(self) -> None:
        await asyncio.to_thread(
            self._call, lambda: self._ptz.Stop({"ProfileToken": self._token, "PanTilt": True, "Zoom": False}), "Stop"
        )

    # -- images -----------------------------------------------------------------------------
    async def snapshot(self) -> np.ndarray:
        if self.snapshot_url:
            async with httpx.AsyncClient(timeout=8) as client:
                response = await client.get(self.snapshot_url)
                response.raise_for_status()
            frame = cv2.imdecode(np.frombuffer(response.content, np.uint8), cv2.IMREAD_COLOR)
            if frame is None:
                raise RuntimeError("snapshot URL did not return a JPEG/PNG image")
            return frame
        if not self.stream_url:
            raise RuntimeError("no stream URL or snapshot URL configured")
        if not self.persistent_stream:
            return await asyncio.to_thread(single_frame, self.stream_url)
        if self._rtsp is None:
            self._rtsp = RtspReader(self.stream_url)
        return await asyncio.to_thread(self._rtsp.frame)

    def close(self) -> None:
        if self._rtsp is not None:
            self._rtsp.close()

