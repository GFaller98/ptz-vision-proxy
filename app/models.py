import datetime as dt
import uuid

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


def new_id() -> str:
    return str(uuid.uuid4())


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


class Camera(Base):
    __tablename__ = "cameras"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(100), unique=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    # Driver id from app/camera/drivers. "onvif" (the default and the only value older versions stored) = tplink_tapo.
    adapter_type: Mapped[str] = mapped_column(String(20), default="onvif")

    # Real camera connection
    onvif_host: Mapped[str] = mapped_column(String(255))
    onvif_port: Mapped[int] = mapped_column(Integer, default=2020)
    onvif_username: Mapped[str] = mapped_column(String(255), default="")
    onvif_password_enc: Mapped[str] = mapped_column(Text, default="")
    stream_url_enc: Mapped[str] = mapped_column(Text, default="")  # rtsp://…
    snapshot_url_enc: Mapped[str] = mapped_column(Text, default="")  # optional http(s) JPEG URL, e.g. go2rtc
    profile_token: Mapped[str | None] = mapped_column(String(255), nullable=True)
    capabilities: Mapped[dict] = mapped_column(JSON, default=dict)

    # Proxy that Frigate talks to
    proxy_port: Mapped[int] = mapped_column(Integer, unique=True)

    # Alignment behaviour
    tolerance_px: Mapped[float] = mapped_column(Float, default=6.0)
    max_iterations: Mapped[int] = mapped_column(Integer, default=8)
    max_offset_fraction: Mapped[float] = mapped_column(Float, default=0.15)
    step_gain: Mapped[float] = mapped_column(Float, default=0.75)
    settle_min_seconds: Mapped[float] = mapped_column(Float, default=0.8)
    settle_timeout_seconds: Mapped[float] = mapped_column(Float, default=10.0)

    # Consistent taps for manual control from Frigate
    nudge_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    nudge_px: Mapped[int] = mapped_column(Integer, default=40)
    tap_window_ms: Mapped[int] = mapped_column(Integer, default=250)

    # Result of the calibration run (see app.control.calibration.Calibration)
    calibration: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    # Dead-reckoned position for cameras without position feedback (drivers with virtual presets), in the
    # driver's move units. Best effort: updated after every emulated move or held move, and reset when
    # alignment confirms the camera is at a virtual preset.
    pose_pan: Mapped[float] = mapped_column(Float, default=0.0)
    pose_tilt: Mapped[float] = mapped_column(Float, default=0.0)

    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=utcnow)
    updated_at: Mapped[dt.datetime] = mapped_column(DateTime, default=utcnow, onupdate=utcnow)

    presets: Mapped[list["Preset"]] = relationship(back_populates="camera", cascade="all, delete-orphan")


class Preset(Base):
    """A preset. Frigate sees the same tokens through the proxy.

    native: stored on the physical camera and loaded from it. virtual: stored only here, for cameras
    without presets; pose_pan/pose_tilt is where the camera was (dead-reckoned) when it was saved.
    """

    __tablename__ = "presets"
    __table_args__ = (UniqueConstraint("camera_id", "token"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    camera_id: Mapped[str] = mapped_column(ForeignKey("cameras.id", ondelete="CASCADE"), index=True)
    token: Mapped[str] = mapped_column(String(255))
    name: Mapped[str] = mapped_column(String(255))
    kind: Mapped[str] = mapped_column(String(10), default="native")  # native | virtual
    pose_pan: Mapped[float | None] = mapped_column(Float, nullable=True)
    pose_tilt: Mapped[float | None] = mapped_column(Float, nullable=True)
    alignment_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    ignore_cells: Mapped[list] = mapped_column(JSON, default=list)  # indices into the 16x9 grid
    last_status: Mapped[str] = mapped_column(String(40), default="never_run")
    last_result: Mapped[dict] = mapped_column(JSON, default=dict)
    last_run_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)

    camera: Mapped[Camera] = relationship(back_populates="presets")
    references: Mapped[list["Reference"]] = relationship(
        back_populates="preset", cascade="all, delete-orphan", order_by="Reference.created_at"
    )
    landmarks: Mapped[list["Landmark"]] = relationship(
        back_populates="preset", cascade="all, delete-orphan", order_by="Landmark.created_at"
    )


class Reference(Base):
    """One saved view of a preset under one lighting condition.

    offset_x/offset_y: where the scene content of this image sits relative to the master
    reference, in full-resolution pixels (content_here = content_master + offset).
    """

    __tablename__ = "references"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    preset_id: Mapped[str] = mapped_column(ForeignKey("presets.id", ondelete="CASCADE"), index=True)
    image_path: Mapped[str] = mapped_column(Text)
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    label: Mapped[str] = mapped_column(String(100))
    lighting: Mapped[dict] = mapped_column(JSON, default=dict)
    offset_x: Mapped[float] = mapped_column(Float, default=0.0)
    offset_y: Mapped[float] = mapped_column(Float, default=0.0)
    is_master: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(20), default="active")  # active | suggested
    use_count: Mapped[int] = mapped_column(Integer, default=0)
    last_used_at: Mapped[dt.datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=utcnow)

    preset: Mapped[Preset] = relationship(back_populates="references")


class Landmark(Base):
    """A fixed object the user clicked. Coordinates are normalised to the master reference."""

    __tablename__ = "landmarks"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    preset_id: Mapped[str] = mapped_column(ForeignKey("presets.id", ondelete="CASCADE"), index=True)
    x: Mapped[float] = mapped_column(Float)
    y: Mapped[float] = mapped_column(Float)
    w: Mapped[float] = mapped_column(Float)
    h: Mapped[float] = mapped_column(Float)
    label: Mapped[str] = mapped_column(String(100), default="Landmark")
    source: Mapped[str] = mapped_column(String(20), default="click")  # click | suggested
    badge: Mapped[str] = mapped_column(String(10), default="green")  # green | yellow | red
    reason: Mapped[str] = mapped_column(Text, default="")
    quality: Mapped[dict] = mapped_column(JSON, default=dict)  # per reference id
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=utcnow)

    preset: Mapped[Preset] = relationship(back_populates="landmarks")


class Event(Base):
    __tablename__ = "events"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    camera_id: Mapped[str] = mapped_column(String(36), index=True)
    preset_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    kind: Mapped[str] = mapped_column(String(40))
    level: Mapped[str] = mapped_column(String(10), default="info")  # info | success | warning | error
    message: Mapped[str] = mapped_column(Text)
    details: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[dt.datetime] = mapped_column(DateTime, default=utcnow, index=True)
