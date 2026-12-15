import logging

from app.database import SessionLocal
from app.models import Event

logger = logging.getLogger("ptz.events")


def record_event(
    camera_id: str,
    kind: str,
    message: str,
    *,
    preset_id: str | None = None,
    level: str = "info",
    details: dict | None = None,
) -> None:
    """Store a human-readable event. Uses its own session so callers never share transactions."""
    db = SessionLocal()
    try:
        db.add(Event(camera_id=camera_id, preset_id=preset_id, kind=kind, level=level, message=message, details=details or {}))
        db.commit()
    finally:
        db.close()
    log_level = {"success": logging.INFO, "warning": logging.WARNING, "error": logging.ERROR}.get(level, logging.INFO)
    logger.log(log_level, message, extra={"event": {"camera_id": camera_id, "kind": kind, **(details or {})}})
