"""The camera catalog stays in step with the drivers, the README and its own schema.

Adding a driver without a catalog entry, or changing a driver's default port without the catalog, fails here.
"""

import ipaddress
import json
import re
from pathlib import Path

import httpx
import pytest

from app.api import schemas_out as out
from app.camera import catalog as cat
from app.camera.drivers import DRIVERS
from app.camera.onvif import probe_soap
from app.main import app

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).parent / "fixtures" / "onvif"
CATALOG = cat.load_catalog()
ONVIF_MODELS = [m for m in CATALOG.models if m.onvif]


def fixture_device(catalog_id: str) -> dict[str, str]:
    root = probe_soap.parse((FIXTURES / f"{catalog_id}.device_info.xml").read_bytes())
    device = probe_soap.device_information(root)
    assert device is not None
    return device


def test_catalog_parses_and_ids_are_unique():
    ids = [m.id for m in CATALOG.models]
    assert len(ids) == len(set(ids))
    assert CATALOG.get(cat.GENERIC_ID) is not None


@pytest.mark.parametrize("model", CATALOG.models, ids=lambda m: m.id)
def test_aliases_are_lowercase_and_unique(model):
    for aliases in (model.brand_aliases, model.model_aliases):
        assert all(a == a.lower().strip() and a for a in aliases)
        assert len(aliases) == len(set(aliases))


@pytest.mark.parametrize("model", CATALOG.models, ids=lambda m: m.id)
def test_every_entry_points_at_a_real_driver(model):
    assert model.driver in DRIVERS, f"{model.id}: no driver {model.driver!r} in DRIVERS"
    assert not DRIVERS[model.driver].info.simulated, "the simulator comes from /api/drivers, not the catalog"


@pytest.mark.parametrize("driver_id", [d for d, drv in DRIVERS.items() if not drv.info.simulated])
def test_every_driver_has_a_catalog_entry(driver_id):
    entries = [m for m in CATALOG.models if m.driver == driver_id and m.status != "fallback"]
    assert entries, (f"Driver {driver_id!r} has no entry in app/camera/catalog.json. "
                     "Add one (see CLAUDE.md, Camera catalog) so the add-camera dialog can offer and detect it.")


@pytest.mark.parametrize("model", [m for m in CATALOG.models if m.status != "fallback"], ids=lambda m: m.id)
def test_entries_agree_with_their_driver(model):
    info = DRIVERS[model.driver].info
    assert model.vendor == info.vendor, f"{model.id}: vendor differs from DriverInfo.vendor"
    if info.default_onvif_port is None:
        assert model.onvif is None
    else:
        assert model.onvif is not None, f"{model.id}: an ONVIF driver needs onvif ports and a fingerprint"
        assert model.onvif.ports[0] == info.default_onvif_port, f"{model.id}: first port != default_onvif_port"
    if model.rtsp and not model.rtsp.direct_read:
        assert model.picture.prefer == "go2rtc_frame", f"{model.id}: the app cannot read its RTSP, prefer go2rtc"
    if model.rtsp:
        assert sum(s.recommended for s in model.rtsp.streams) == 1, f"{model.id}: recommend exactly one stream"


@pytest.mark.parametrize("model", ONVIF_MODELS, ids=lambda m: m.id)
def test_fingerprints_compile_and_are_anchored(model):
    fingerprint = model.onvif.fingerprint
    rules = [r for r in (fingerprint.manufacturer, fingerprint.model, fingerprint.hardware_id, fingerprint.firmware) if r]
    assert rules, f"{model.id}: an ONVIF model needs at least one fingerprint field"
    for rule in rules:
        assert rule.regex.startswith("^")
        rule.compiled()


def test_tested_models_rest_on_verified_fields():
    # "tested" means someone added this camera: at least the model or firmware was seen on hardware.
    for model in ONVIF_MODELS:
        if model.status == "tested" and model.id != "tplink_tapo":  # Tapo predates detection; see fixtures/README
            fp = model.onvif.fingerprint
            assert any(r and r.verified for r in (fp.model, fp.firmware)), model.id


@pytest.mark.parametrize("model", ONVIF_MODELS, ids=lambda m: m.id)
def test_each_fixture_ranks_its_own_entry_first(model):
    path = FIXTURES / f"{model.id}.device_info.xml"
    assert path.exists(), f"add a sanitized fixture {path.relative_to(ROOT)} (python -m app.camera.detect)"
    ranked = cat.rank(fixture_device(model.id), model.onvif.ports)
    assert ranked and ranked[0].model.id == model.id, [c.model.id for c in ranked]


def test_gwell_models_are_told_apart_by_firmware_family():
    for own, other in (("gwell_yoosee_a28b", "gwell_yoosee_e27"), ("gwell_yoosee_e27", "gwell_yoosee_a28b")):
        ranked = {c.model.id: c for c in cat.rank(fixture_device(own), [5000])}
        assert ranked[own].confidence == "high"
        assert ranked[other].confidence != "high"


def test_unverified_matches_never_reach_high():
    ranked = cat.rank(fixture_device("tplink_tapo"), [2020])
    assert ranked[0].model.id == "tplink_tapo" and ranked[0].confidence == "medium"


def test_unknown_onvif_camera_gets_the_generic_entry():
    ranked = cat.rank({"manufacturer": "Acme", "model": "PTZ-1"}, [80])
    assert [c.model.id for c in ranked] == [cat.GENERIC_ID]
    assert ranked[0].confidence == "low"
    assert cat.rank(None, []) == []


def test_port_only_evidence_is_low():
    ranked = cat.rank(None, [2020])
    assert [c.model.id for c in ranked] == ["tplink_tapo"]
    assert ranked[0].confidence == "low"


def test_lens_layout_moves_the_score():
    stacked = cat.rank(fixture_device("xiongmai_icsee_a28b"), [8899], [(2304, 2592)])[0]
    single = cat.rank(fixture_device("xiongmai_icsee_a28b"), [8899], [(1920, 1080)])[0]
    assert stacked.score > single.score
    assert "Stacked dual-lens picture" in stacked.reasons


def test_committed_schema_matches_the_models():
    committed = json.loads((Path(cat.__file__).with_name("catalog.schema.json")).read_text(encoding="utf-8"))
    assert committed == cat.json_schema(), "run: python -m app.camera.catalog --schema"


def test_catalog_fits_the_api_contract():
    out.CatalogOut.model_validate(CATALOG.as_api())


async def test_catalog_route():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        assert (await client.get("/api/catalog")).status_code == 401
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        response = await client.get("/api/catalog")
    assert response.status_code == 200
    assert [m["id"] for m in response.json()["models"]] == [m.id for m in CATALOG.models]


def test_readme_lists_every_driver():
    readme = ROOT / "README.md"
    if not readme.exists():  # the Docker build context leaves out *.md
        pytest.skip("README.md not available")
    text = readme.read_text(encoding="utf-8")
    for driver_id in DRIVERS:
        assert f"`{driver_id}`" in text, f"README 'Camera drivers' does not list {driver_id}"
    for model in CATALOG.models:
        if model.docs and "#" in model.docs:
            anchor = model.docs.split("#", 1)[1]
            headings = {_anchor(h) for h in re.findall(r"^#+ (.+)$", text, flags=re.M)}
            assert anchor in headings, f"{model.id}: README has no heading for #{anchor}"


def _anchor(heading: str) -> str:
    # GitHub's slug: lowercase, drop punctuation except - and space, spaces become -.
    return re.sub(r"[^\w\- ]", "", heading.strip().lower()).replace(" ", "-")


# -- privacy: the repo is public -------------------------------------------------------------------
DOC_RANGES = [ipaddress.ip_network(n) for n in ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24")]
PRIVACY_FILES = [Path(cat.__file__).with_name("catalog.json"), *sorted(FIXTURES.glob("*"))]


@pytest.mark.parametrize("path", PRIVACY_FILES, ids=lambda p: p.name)
def test_no_private_data_in_catalog_and_fixtures(path):
    text = path.read_text(encoding="utf-8")
    for match in re.findall(r"(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])", text):
        try:
            address = ipaddress.ip_address(match)
        except ValueError:
            continue  # a version string such as 5.07.10010.346532
        assert any(address in net for net in DOC_RANGES), f"{path.name}: IP {match} outside the documentation ranges"
    assert not re.search(r"\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\b", text.replace("00:00:00:00:00:00", "")), \
        f"{path.name}: MAC address"
    assert not re.search(r"<(?:\w+:)?SerialNumber>[^<\s]+<", text), f"{path.name}: serial number"
