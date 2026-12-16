"""Response models for the JSON API.

Every route declares one of these as its response_model. They are the contract the React front-end is generated
from (scripts/export-openapi.py writes frontend/openapi.json). Models built by the serialisers in routes.py forbid
extra keys, so a serialiser that adds a key without updating its model fails the tests. Models that mirror JSON
stored in the database (lighting, job results, event details) accept extra keys, so old rows keep loading.
"""

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

LightingState = Literal["day", "night_color", "night_ir"]


class OutModel(BaseModel):
    # Fields with defaults are always present in responses, so the schema marks them required.
    model_config = ConfigDict(extra="forbid", json_schema_serialization_defaults_required=True)


class StoredModel(BaseModel):
    model_config = ConfigDict(extra="allow", json_schema_serialization_defaults_required=True)


# -- session, health, settings, drivers ------------------------------------------------------------
class SessionOut(OutModel):
    signed_in: bool
    username: str | None = None


class HealthOut(OutModel):
    status: str
    version: str  # build id baked into the image ("dev" from source)
    app_version: str


class SettingsOut(OutModel):
    simulation_enabled: bool


class DriverCapabilitiesOut(OutModel):
    relative_move_native: bool
    presets: Literal["native", "virtual"]
    status_reliable: bool
    stop_supported: bool
    motion_latency: float
    nudge_fallback: float
    move_quantum: float
    min_offset_fraction: float
    min_backlash: tuple[float, float]
    settle_min_seconds: float | None


class DriverOut(OutModel):
    id: str
    vendor: str
    model: str
    label: str
    default_onvif_port: int | None
    needs_connection: bool
    simulated: bool
    capabilities: DriverCapabilitiesOut


# -- jobs ------------------------------------------------------------------------------------------
class JobLogEntry(StoredModel):
    t: str
    text: str
    level: str = "info"


class JobOut(OutModel):
    id: str
    camera_id: str
    kind: Literal["align", "calibrate"]
    preset_id: str | None
    state: Literal["running", "done", "failed", "cancelled"]
    progress: float
    message: str
    log: list[JobLogEntry]
    result: dict[str, Any] | None
    started_at: str
    finished_at: str | None


class CancelOut(OutModel):
    cancelled: bool


# -- lighting --------------------------------------------------------------------------------------
class LightingOut(StoredModel):
    brightness: float
    saturation: float
    infrared: bool
    label: str
    state: LightingState | None = None  # filled by the lighting-state work (WP4)
    borderline: bool = False


# -- presets ---------------------------------------------------------------------------------------
class PresetOut(OutModel):
    id: str
    camera_id: str
    token: str
    name: str
    kind: Literal["native", "virtual"]
    alignment_enabled: bool
    setup: Literal["needs_reference", "needs_landmarks", "ready"]
    references: int
    suggested_references: int
    landmarks: int
    lighting_labels: list[str]
    last_status: str | None
    last_result: dict[str, Any]
    last_run_at: str | None
    lighting_states: list[LightingState] = []


class ReferenceOut(OutModel):
    id: str
    label: str
    lighting: LightingOut | None
    status: Literal["active", "suggested"]
    is_master: bool
    offset: tuple[float, float]
    width: int
    height: int
    use_count: int
    last_used_at: str | None
    created_at: str | None
    image_url: str
    state: LightingState | None = None
    state_source: Literal["detected", "manual"] = "detected"


class LandmarkOut(OutModel):
    id: str
    label: str
    x: float
    y: float
    w: float
    h: float
    badge: Literal["green", "yellow", "red"]
    reason: str
    enabled: bool
    source: str
    per_reference: dict[str, dict[str, Any]]


class SlotStatsPart(OutModel):
    runs: int
    aligned_rate: float
    median_confidence: float | None


class SlotStatsOut(OutModel):
    runs: int
    aligned_rate: float
    median_confidence: float | None
    median_error_px: float | None
    own_sample_rate: float | None
    own: SlotStatsPart | None
    borrowed: SlotStatsPart | None


class LightingSlotOut(OutModel):
    state: LightingState
    label: str
    active_ids: list[str]
    suggested_ids: list[str]
    has_master: bool
    landmarks_ok: int
    landmarks_total: int
    stats: SlotStatsOut | None


class FrameSizeOut(OutModel):
    width: int
    height: int


class PresetCameraOut(OutModel):
    id: str
    name: str
    calibrated: bool
    tolerance_px: float
    live_preview: bool = Field(description="The camera streams live video through go2rtc (see CameraOut)")


class PresetDetailOut(PresetOut):
    ignore_cells: list[int]
    overlay_cells: list[int]
    frame: FrameSizeOut | None
    reference_list: list[ReferenceOut]
    landmark_list: list[LandmarkOut]
    camera: PresetCameraOut
    lighting_slots: list[LightingSlotOut] = []


class LandmarkClickOut(OutModel):
    landmark: LandmarkOut
    preset: PresetDetailOut


class SuggestOut(OutModel):
    added: int
    preset: PresetDetailOut


class OkOut(OutModel):
    ok: bool


# -- cameras ---------------------------------------------------------------------------------------
class CalibrationOut(OutModel):
    mounting: str
    directions: str
    pan_px_per_unit: float
    tilt_px_per_unit: float
    backlash_px: list[float]
    backlash_floor_px: list[float]
    min_step_px: list[float]
    repeatability_px: list[float]
    expected_precision_px: float
    recommended_tolerance_px: float
    overlay_cells: int
    min_command_px: list[float]
    motion_latency_s: float | None
    calibrated_at: str | None


class CameraSettingsOut(OutModel):
    tolerance_px: float
    max_iterations: int
    max_offset_fraction: float
    step_gain: float
    settle_min_seconds: float
    settle_timeout_seconds: float
    nudge_enabled: bool
    nudge_px: int
    tap_window_ms: int


class CameraOut(OutModel):
    id: str
    name: str
    enabled: bool
    adapter_type: str
    driver: str
    driver_label: str
    presets_mode: Literal["native", "virtual"]
    onvif_host: str
    onvif_port: int | None
    onvif_username: str
    stream_url: str  # credentials redacted
    snapshot_url: str  # credentials redacted
    live_preview: bool = Field(description="The snapshot URL is go2rtc's, so /api/cameras/{id}/live streams video")
    proxy_port: int
    proxy_running: bool
    capabilities: dict[str, Any]  # what the camera reported over ONVIF (relative_move, continuous_move, ...)
    calibration: CalibrationOut | None
    settings: CameraSettingsOut
    job: JobOut | None
    presets_total: int
    presets_ready: int
    presets: list[PresetOut] | None = None


class CameraCreateOut(OutModel):
    camera: CameraOut
    warnings: list[str]


class CameraUpdateOut(CameraCreateOut):
    pass


class DiscoverOut(CameraCreateOut):
    pass


class TestOnvifOut(OutModel):
    ok: bool
    message: str
    presets: list[str] | None = None
    capabilities: dict[str, Any] | None = None


class TestImageOut(OutModel):
    ok: bool
    message: str
    width: int | None = None
    height: int | None = None
    preview: str | None = None  # data:image/jpeg;base64,... (320 px wide) when the request asked for it


class TestConnectionOut(OutModel):
    onvif: TestOnvifOut
    image: TestImageOut


class NudgeOut(OutModel):
    pan: float
    tilt: float
    calibrated: bool


class SimulateOut(OutModel):
    lighting: LightingState
    inverted: bool


class FrigateConfigOut(OutModel):
    yaml: str


# -- measuring -------------------------------------------------------------------------------------
class MeasuredLandmarkOut(OutModel):
    id: str
    x: float
    y: float
    w: float
    h: float
    found: bool


class MeasureOut(OutModel):
    """One frame compared with a preset's saved views. The match fields are null when nothing matched."""

    ok: bool
    reason: str
    tolerance_px: float
    preset_id: str
    preset_name: str
    dx: float | None = None
    dy: float | None = None
    distance: float | None = None
    within_tolerance: bool | None = None
    too_far: bool | None = None
    confidence: float | None = None
    reference: str | None = None  # label of the saved view that matched
    method: str | None = None
    landmarks: list[MeasuredLandmarkOut] = []
    lighting: LightingOut | None = None
    reference_id: str | None = None
    reference_state: LightingState | None = None


class CheckOut(MeasureOut):
    capture_url: str


class AlignmentMeasuredOut(MeasureOut):
    state: Literal["measured"]
    capture_url: str
    last_called: bool


class AlignmentNoMatchOut(MeasureOut):
    state: Literal["no_match"]
    message: str
    capture_url: str


class AlignmentNotSetUpOut(OutModel):
    state: Literal["not_set_up"]
    message: str


class AlignmentBusyOut(OutModel):
    state: Literal["busy"]
    message: str


AlignmentOut = Annotated[
    AlignmentMeasuredOut | AlignmentNoMatchOut | AlignmentNotSetUpOut | AlignmentBusyOut,
    Field(discriminator="state"),
]


class EstimateOut(OutModel):
    ok: bool
    dx: float
    dy: float
    confidence: float
    method: str
    reason: str | None = None
    reference_id: str | None = None


class CaptureSlotOut(OutModel):
    state: LightingState
    active: int
    suggested: int


class CaptureOut(OutModel):
    capture_id: str
    capture_url: str
    lighting: LightingOut
    width: int
    height: int
    estimate: EstimateOut
    first: bool
    slot: CaptureSlotOut | None = None


# -- activity --------------------------------------------------------------------------------------
class EventOut(OutModel):
    id: str
    camera_id: str | None
    preset_id: str | None
    kind: str
    level: Literal["info", "success", "warning", "error"]
    message: str
    details: dict[str, Any]
    created_at: str | None


# -- camera catalog and detection (implemented by app/api/catalog_routes.py) -----------------------
class CatalogFingerprintFieldOut(OutModel):
    regex: str
    flags: Literal["i"] | None = None
    verified: bool


class CatalogFingerprintOut(OutModel):
    manufacturer: CatalogFingerprintFieldOut | None = None
    model: CatalogFingerprintFieldOut | None = None
    hardware_id: CatalogFingerprintFieldOut | None = None
    firmware: CatalogFingerprintFieldOut | None = None


class CatalogOnvifOut(OutModel):
    ports: list[int]
    device_service_path: str
    auth: Literal["ws_security", "digest", "ignored"]
    close_connection: bool
    fingerprint: CatalogFingerprintOut
    lenses: Literal["single", "stacked", "stacked_or_single"]


class CatalogStreamOut(OutModel):
    id: Literal["main", "sub"]
    path: str
    resolution: str | None
    recommended: bool
    note: str | None = None


class CatalogRtspOut(OutModel):
    port: int
    direct_read: bool
    streams: list[CatalogStreamOut]


class CatalogPictureOut(OutModel):
    prefer: Literal["rtsp", "go2rtc_frame"]


class CatalogHintsOut(OutModel):
    account: str
    stream: str
    setup: list[str]


class CatalogModelOut(OutModel):
    id: str
    driver: str
    vendor: str
    brand_aliases: list[str]
    model: str
    model_aliases: list[str]
    status: Literal["tested", "unverified", "fallback"]
    distinguish: str | None
    onvif: CatalogOnvifOut | None
    rtsp: CatalogRtspOut | None
    picture: CatalogPictureOut
    hints: CatalogHintsOut
    docs: str | None


class CatalogOut(OutModel):
    version: int
    models: list[CatalogModelOut]


class DetectProbeOut(OutModel):
    port: int
    result: Literal["onvif", "auth_required", "open", "closed", "timeout", "not_onvif"]
    auth: Literal["ignored", "ws_security", "digest"] | None = None
    ms: int | None = None


class DetectDeviceOut(OutModel):
    manufacturer: str | None = None
    model: str | None = None
    firmware: str | None = None
    hardware_id: str | None = None


class DetectStreamOut(OutModel):
    url: str  # never carries credentials
    needs_credentials: bool
    source: Literal["camera", "catalog"]


class DetectStreamOptionOut(OutModel):
    id: str
    url: str


class DetectPrefillOut(OutModel):
    adapter_type: str
    onvif_host: str
    onvif_port: int | None
    stream: DetectStreamOut | None
    streams: list[DetectStreamOptionOut]
    settle_min_seconds: float | None


class DetectCandidateOut(OutModel):
    catalog_id: str
    driver: str
    label: str
    confidence: Literal["high", "medium", "low"]
    score: float
    reasons: list[str]
    distinguish: str | None = None
    prefill: DetectPrefillOut


class DetectOut(OutModel):
    host: str
    elapsed_ms: int
    probes: list[DetectProbeOut]
    device: DetectDeviceOut | None
    candidates: list[DetectCandidateOut]
    warnings: list[str]
