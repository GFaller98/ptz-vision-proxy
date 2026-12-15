"""Camera catalog and auto-detection routes. The work happens in app/camera/catalog.py and app/camera/detect.py."""

from fastapi import APIRouter, HTTPException

from app.api import schemas
from app.api import schemas_out as out
from app.api.routes import admin
from app.camera import detect as detection
from app.camera.catalog import load_catalog
from app.config import get_settings

router = APIRouter(prefix="/api")


@router.get("/catalog", dependencies=admin, response_model=out.CatalogOut)
async def catalog() -> dict:
    return load_catalog().as_api()


@router.post("/cameras/detect", dependencies=admin, response_model=out.DetectOut)
async def detect(payload: schemas.DetectIn) -> dict:
    """Probe one address for an ONVIF camera and rank the catalog models that fit. Credentials stay in the body."""
    try:
        return await detection.detect(payload.host, payload.username, payload.password, payload.port,
                                      allow_public=get_settings().detect_allow_public)
    except detection.DetectError as exc:
        raise HTTPException(exc.status, exc.message) from None
