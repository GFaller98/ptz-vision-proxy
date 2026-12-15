"""Old import path for the ONVIF client.

The generic client lives in app/camera/onvif/client.py and the Tapo one in app/camera/drivers/tplink_tapo/.
Before drivers existed this OnvifCameraClient was the Tapo client, so the name still points at it here.
"""

from app.camera.drivers.tplink_tapo.client import TapoCameraClient as OnvifCameraClient  # noqa: F401
from app.camera.onvif.client import _fault_reason, _soap_fault  # noqa: F401
