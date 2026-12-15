"""The simulated camera's ONVIF service: the proxy answers every request itself."""

import xml.etree.ElementTree as ET

from fastapi import Response

from app.camera.drivers.base import ProxyContext, ProxyHooks
from app.camera.onvif.soap import SOAP_MEDIA_TYPE, TDS, TPTZ, TRT, TT, SoapRequest, soap_envelope


class SimulationProxyHooks(ProxyHooks):
    async def intercept(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        """Stand-in for a real camera's ONVIF service when the camera is simulated."""
        client = ctx.client()
        children: list[ET.Element] = []
        namespace = TPTZ
        if request.operation == "GetPresets":
            _, _, presets = await client.discover()
            for p in presets:
                element = ET.Element(f"{{{TPTZ}}}Preset", token=p.token)
                ET.SubElement(element, f"{{{TT}}}Name").text = p.name
                children.append(element)
        elif request.operation == "GotoPreset":
            await client.goto_preset(request.preset_token or "")
        elif request.operation == "ContinuousMove" and request.velocity:
            await client.continuous_move(*request.velocity)
        elif request.operation == "Stop":
            await client.stop()
        elif request.operation == "GetStatus":
            status = ET.Element(f"{{{TPTZ}}}PTZStatus")
            ET.SubElement(ET.SubElement(status, f"{{{TT}}}MoveStatus"), f"{{{TT}}}PanTilt").text = "IDLE"
            children.append(status)
        elif request.operation in ("GetDeviceInformation", "GetCapabilities", "GetServices"):
            namespace = TDS
        elif request.operation in ("GetProfiles", "GetStreamUri"):
            namespace = TRT
        return Response(soap_envelope(namespace, request.operation, children), media_type=SOAP_MEDIA_TYPE)
