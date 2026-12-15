from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.camera.drivers import ALIASES, DRIVERS, get_driver

LightingState = Literal["day", "night_color", "night_ir"]


def _check_url(value: str, schemes: tuple[str, ...], name: str) -> str:
    value = value.strip()
    if value and not value.lower().startswith(schemes):
        raise ValueError(f"{name} must start with {' or '.join(schemes)}")
    return value


class CameraConnection(BaseModel):
    # A driver id (a key of DRIVERS, or an alias such as "onvif", which means tplink_tapo).
    adapter_type: str = "onvif"
    onvif_host: str = Field(default="", max_length=255)
    onvif_port: int | None = Field(default=None, ge=1, le=65535)  # None: the driver's default port
    onvif_username: str = Field(default="", max_length=255)
    onvif_password: str = Field(default="", max_length=255)
    stream_url: str = ""
    snapshot_url: str = ""

    @field_validator("adapter_type")
    @classmethod
    def known_driver(cls, value: str) -> str:
        value = value.strip()
        if value not in DRIVERS and value not in ALIASES:
            raise ValueError(f"Unknown camera model “{value}”")
        return value

    @field_validator("stream_url")
    @classmethod
    def stream(cls, value: str) -> str:
        return _check_url(value, ("rtsp://", "rtsps://"), "Stream URL")

    @field_validator("snapshot_url")
    @classmethod
    def snapshot(cls, value: str) -> str:
        return _check_url(value, ("http://", "https://"), "Snapshot URL")

    @model_validator(mode="after")
    def complete(self):
        driver = get_driver(self.adapter_type)
        if self.onvif_port is None:
            self.onvif_port = driver.info.default_onvif_port or 2020
        if driver.info.needs_connection:
            missing = [label for label, value in (("camera IP address", self.onvif_host), ("username", self.onvif_username),
                                                  ("password", self.onvif_password)) if not value.strip()]
            if missing:
                raise ValueError("Please fill in: " + ", ".join(missing))
            if not (self.stream_url or self.snapshot_url):
                raise ValueError("Please give an RTSP stream URL or a snapshot URL so the app can see the camera")
        return self


class CameraTestIn(CameraConnection):
    # True: the answer carries a small JPEG of the picture (image.preview, a data URL).
    preview: bool = False


class CameraCreate(CameraConnection):
    name: str = Field(min_length=1, max_length=100)
    proxy_port: int = Field(ge=1024, le=65535)
    settle_min_seconds: float | None = Field(default=None, ge=0, le=10)  # None: the driver's default


class CameraUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    enabled: bool | None = None
    proxy_port: int | None = Field(default=None, ge=1024, le=65535)
    onvif_host: str | None = None
    onvif_port: int | None = Field(default=None, ge=1, le=65535)
    onvif_username: str | None = None
    onvif_password: str | None = None  # empty/None keeps the stored password
    stream_url: str | None = None
    snapshot_url: str | None = None
    tolerance_px: float | None = Field(default=None, ge=1, le=50)
    max_iterations: int | None = Field(default=None, ge=1, le=20)
    max_offset_fraction: float | None = Field(default=None, ge=0.02, le=0.4)
    step_gain: float | None = Field(default=None, ge=0.2, le=1.0)
    settle_min_seconds: float | None = Field(default=None, ge=0, le=10)
    settle_timeout_seconds: float | None = Field(default=None, ge=1, le=60)
    nudge_enabled: bool | None = None
    nudge_px: int | None = Field(default=None, ge=5, le=400)
    tap_window_ms: int | None = Field(default=None, ge=80, le=1000)

    @field_validator("stream_url")
    @classmethod
    def stream(cls, value: str | None) -> str | None:
        return None if value is None else _check_url(value, ("rtsp://", "rtsps://"), "Stream URL")

    @field_validator("snapshot_url")
    @classmethod
    def snapshot(cls, value: str | None) -> str | None:
        return None if value is None else _check_url(value, ("http://", "https://"), "Snapshot URL")


class AlignIn(BaseModel):
    # True: correct from where the camera is now, without sending it to the preset first.
    skip_goto: bool = False


class CalibrateIn(BaseModel):
    preset_id: str | None = None


class NudgeIn(BaseModel):
    direction: Literal["left", "right", "up", "down"]
    px: int = Field(default=40, ge=2, le=400)


class PresetPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    alignment_enabled: bool | None = None
    ignore_cells: list[int] | None = None


class ReferenceSave(BaseModel):
    capture_id: str
    offset_x: float = 0.0
    offset_y: float = 0.0
    label: str | None = Field(default=None, max_length=100)
    # Lighting slot to store the view in. None: the state detected in the picture.
    state: LightingState | None = None


class ReferencePatch(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=100)
    status: Literal["active"] | None = None
    state: LightingState | None = None  # move the view to another lighting slot
    is_master: bool | None = None  # true: make this view the main one


class ClickIn(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)


class LandmarkPatch(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=100)
    enabled: bool | None = None
    # New box in master-sample coordinates (0..1). The server re-grades the box.
    x: float | None = Field(default=None, ge=0, le=1)
    y: float | None = Field(default=None, ge=0, le=1)
    w: float | None = Field(default=None, gt=0, le=1)
    h: float | None = Field(default=None, gt=0, le=1)


class SimulationIn(BaseModel):
    lighting: LightingState | None = None
    inverted: bool | None = None


class VirtualPresetIn(BaseModel):
    name: str = Field(min_length=1, max_length=255)

    @field_validator("name")
    @classmethod
    def strip(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Please give the preset a name")
        return value.strip()


class DetectIn(BaseModel):
    """Find out which camera answers at an address. Credentials only travel in this body."""

    host: str = Field(min_length=1, max_length=255)
    username: str = Field(default="", max_length=255)
    password: str = Field(default="", max_length=255)
    port: int | None = Field(default=None, ge=1, le=65535)


class LoginIn(BaseModel):
    username: str = Field(max_length=255)
    password: str = Field(max_length=255)
