"""The camera catalog: which models exist, how to recognise them and what to tell the user while adding one.

app/camera/catalog.json holds the data. DRIVERS (app/camera/drivers) stays the source of truth for behaviour
(capabilities, default port, settle time); the catalog is the source of truth for identification and setup text.
Several catalog models can point at one driver.

    python -m app.camera.catalog --schema    rewrites catalog.schema.json from the models below
"""

import json
import re
import sys
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

CATALOG_PATH = Path(__file__).with_name("catalog.json")
SCHEMA_PATH = Path(__file__).with_name("catalog.schema.json")


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FingerprintField(_Model):
    regex: str = Field(description="Python regular expression, anchored with ^")
    flags: Literal["i"] | None = Field(default=None, description="'i' for a case-insensitive match")
    verified: bool = Field(description="true only when the value was seen on real hardware")

    @field_validator("regex")
    @classmethod
    def anchored(cls, value: str) -> str:
        if not value.startswith("^"):
            raise ValueError("fingerprint regexes start with ^")
        re.compile(value)
        return value

    def compiled(self) -> re.Pattern[str]:
        return re.compile(self.regex, re.IGNORECASE if self.flags == "i" else 0)


class Fingerprint(_Model):
    """GetDeviceInformation fields. firmware is matched against FirmwareVersion."""

    manufacturer: FingerprintField | None = None
    model: FingerprintField | None = None
    hardware_id: FingerprintField | None = None
    firmware: FingerprintField | None = None


class Onvif(_Model):
    ports: list[int] = Field(min_length=1, description="The first one is the driver's default_onvif_port")
    device_service_path: str
    auth: Literal["ws_security", "digest", "ignored"]
    close_connection: bool = Field(description="Send Connection: close (the camera drops kept-alive sockets)")
    fingerprint: Fingerprint
    lenses: Literal["single", "stacked", "stacked_or_single"]


class Stream(_Model):
    id: Literal["main", "sub"]
    path: str = Field(description="Path and query after rtsp://HOST:PORT")
    resolution: str | None
    recommended: bool
    note: str | None = None


class Rtsp(_Model):
    port: int
    direct_read: bool = Field(description="false: the app cannot read the camera's RTSP itself (use go2rtc)")
    streams: list[Stream]


class Picture(_Model):
    prefer: Literal["rtsp", "go2rtc_frame"]


class Hints(_Model):
    account: str
    stream: str
    setup: list[str]


class CatalogModel(_Model):
    id: str = Field(pattern=r"^[a-z0-9]+(_[a-z0-9]+)*$")
    driver: str = Field(description="A key of DRIVERS")
    vendor: str
    brand_aliases: list[str]
    model: str
    model_aliases: list[str]
    status: Literal["tested", "unverified", "fallback"]
    distinguish: str | None
    onvif: Onvif | None
    rtsp: Rtsp | None
    picture: Picture
    hints: Hints
    docs: str | None

    @property
    def label(self) -> str:
        return self.model if self.vendor == "Other" else f"{self.vendor} {self.model}"


class CatalogFile(_Model):
    schema_: str = Field(alias="$schema")
    version: Literal[1]
    models: list[CatalogModel]

    def get(self, model_id: str) -> CatalogModel | None:
        return next((m for m in self.models if m.id == model_id), None)

    def onvif_ports(self) -> list[int]:
        """Every ONVIF port a catalog model uses, in catalog order."""
        return list(dict.fromkeys(p for m in self.models if m.onvif for p in m.onvif.ports))

    def as_api(self) -> dict:
        return {"version": self.version, "models": [m.model_dump(mode="json") for m in self.models]}


@lru_cache
def load_catalog() -> CatalogFile:
    return CatalogFile.model_validate_json(CATALOG_PATH.read_text(encoding="utf-8"))


def json_schema() -> dict:
    return CatalogFile.model_json_schema(by_alias=True)


# -- ranking ---------------------------------------------------------------------------------------
WEIGHTS = {"manufacturer": 0.2, "model": 0.3, "hardware_id": 0.1, "firmware": 0.3}
PORT_WEIGHT = 0.1
LENS_BONUS = 0.1
HIGH = 0.85
MEDIUM = 0.6
FIELD_LABELS = {"manufacturer": "Manufacturer", "model": "Model", "hardware_id": "Hardware", "firmware": "Firmware"}
GENERIC_ID = "onvif_generic"

Confidence = Literal["high", "medium", "low"]


@dataclass
class Candidate:
    model: CatalogModel
    score: float
    confidence: Confidence
    reasons: list[str] = field(default_factory=list)
    port: int | None = None  # the ONVIF port this model answered on


def band(score: float) -> Confidence:
    return "high" if score >= HIGH else "medium" if score >= MEDIUM else "low"


def lens_layout(profiles: list[tuple[int, int]]) -> Literal["single", "stacked"] | None:
    """stacked when a stream is taller than wide (both lenses in one frame), None when nothing is known."""
    if not profiles:
        return None
    return "stacked" if any(h > w for w, h in profiles) else "single"


def _score(model: CatalogModel, device: dict[str, str] | None, answered: list[int],
           profiles: list[tuple[int, int]]) -> Candidate | None:
    onvif = model.onvif
    assert onvif is not None
    reasons: list[str] = []
    specified = matched = 0.0
    fingerprint_hits = 0
    unverified_hit = False
    if device is not None:
        for name, weight in WEIGHTS.items():
            rule: FingerprintField | None = getattr(onvif.fingerprint, name)
            if rule is None:
                continue
            specified += weight
            value = (device.get(name) or "").strip()
            if value and rule.compiled().search(value):
                matched += weight
                fingerprint_hits += 1
                unverified_hit = unverified_hit or not rule.verified
                reasons.append(f"{FIELD_LABELS[name]} “{value}” matches" + ("" if rule.verified else " (unconfirmed)"))
            elif name in ("manufacturer", "model"):
                return None  # a different maker or model line: not this camera
    port = next((p for p in onvif.ports if p in answered), None)
    specified += PORT_WEIGHT
    if port is not None:
        matched += PORT_WEIGHT
        reasons.append(f"ONVIF answers on port {port}")
    if specified == 0 or matched == 0:
        return None
    score = matched / specified
    if fingerprint_hits == 0:
        score *= 0.5  # only the port: many cameras share one
    layout = lens_layout(profiles)
    if layout and onvif.lenses != "stacked_or_single":
        if layout == onvif.lenses:
            score += LENS_BONUS
            reasons.append("Stacked dual-lens picture" if layout == "stacked" else "Single-lens picture")
        else:
            score -= LENS_BONUS
    score = round(max(0.0, min(1.0, score)), 3)
    confidence = band(score)
    if unverified_hit and confidence == "high":
        confidence = "medium"
    return Candidate(model, score, confidence, reasons, port if port is not None else (answered[0] if answered else None))


def rank(device: dict[str, str] | None, answered: list[int], profiles: list[tuple[int, int]] | None = None,
         catalog: CatalogFile | None = None, limit: int = 3) -> list[Candidate]:
    """Catalog models that fit what the camera said, best first.

    device: GetDeviceInformation fields (manufacturer, model, firmware, hardware_id), or None when the camera
    did not tell. answered: ports where an ONVIF server answered (with or without asking for a password).
    profiles: (width, height) of the camera's streams. When ONVIF answered and no model fits, the generic
    ONVIF entry comes back as a low match.
    """
    catalog = catalog or load_catalog()
    candidates = [c for m in catalog.models if m.onvif
                  if (c := _score(m, device, answered, profiles or [])) is not None]
    candidates.sort(key=lambda c: -c.score)
    candidates = candidates[:limit]
    generic = catalog.get(GENERIC_ID)
    if not candidates and answered and generic is not None:
        candidates.append(Candidate(generic, 0.0, "low", ["ONVIF answers, but no known model matches"], answered[0]))
    return candidates


if __name__ == "__main__":
    if sys.argv[1:] != ["--schema"]:
        sys.exit("usage: python -m app.camera.catalog --schema")
    SCHEMA_PATH.write_text(json.dumps(json_schema(), indent=2) + "\n", encoding="utf-8")
    load_catalog.cache_clear()
    load_catalog()  # fails loudly when catalog.json no longer fits the models
    print(f"wrote {SCHEMA_PATH}")
