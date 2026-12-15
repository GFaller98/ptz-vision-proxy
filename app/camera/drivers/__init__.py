"""Camera drivers, one per vendor/model family.

Camera.adapter_type holds a driver id. Older databases store "onvif", which has always meant a Tapo.
"""

import logging

from app.camera.drivers import (
    gwell_yoosee_a28b,
    gwell_yoosee_e27,
    simulation,
    tplink_tapo,
    xiongmai_icsee_a28b,
)
from app.camera.drivers.base import CameraDriver

logger = logging.getLogger(__name__)

DEFAULT_DRIVER = "tplink_tapo"
DRIVERS: dict[str, CameraDriver] = {
    driver.info.id: driver
    for driver in (tplink_tapo.DRIVER, gwell_yoosee_a28b.DRIVER, gwell_yoosee_e27.DRIVER, xiongmai_icsee_a28b.DRIVER,
                   simulation.DRIVER)
}
ALIASES = {"onvif": "tplink_tapo"}

_warned: set[str] = set()


def resolve_driver_id(adapter_type: str | None) -> str:
    """The driver id for a stored adapter_type. Unknown values use the Tapo driver, as before drivers existed."""
    value = ALIASES.get(adapter_type or "", adapter_type or "")
    if value in DRIVERS:
        return value
    if value not in _warned:
        _warned.add(value)
        logger.warning("Unknown camera driver %r; using %s", value, DEFAULT_DRIVER)
    return DEFAULT_DRIVER


def get_driver(adapter_type: str | None) -> CameraDriver:
    return DRIVERS[resolve_driver_id(adapter_type)]
