"""SOAP helpers shared by the ONVIF proxy and the drivers' proxy hooks."""

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from xml.sax.saxutils import escape

SOAP12 = "http://www.w3.org/2003/05/soap-envelope"
TPTZ = "http://www.onvif.org/ver20/ptz/wsdl"
TDS = "http://www.onvif.org/ver10/device/wsdl"
TRT = "http://www.onvif.org/ver10/media/wsdl"
TT = "http://www.onvif.org/ver10/schema"
TER = "http://www.onvif.org/ver10/error"
SOAP_MEDIA_TYPE = "application/soap+xml; charset=utf-8"


@dataclass
class SoapRequest:
    operation: str
    body: bytes
    headers: dict
    path: str
    preset_token: str | None = None
    velocity: tuple[float, float] | None = None


def parse_soap(body: bytes, headers: dict, path: str) -> SoapRequest:
    root = ET.fromstring(body)
    soap_body = next(e for e in root.iter() if e.tag.rsplit("}", 1)[-1] == "Body")
    operation_element = next(iter(soap_body))
    operation = operation_element.tag.rsplit("}", 1)[-1]
    request = SoapRequest(operation, body, headers, path)
    for element in operation_element.iter():
        name = element.tag.rsplit("}", 1)[-1]
        if name == "PresetToken":
            request.preset_token = (element.text or "").strip()
        elif name == "PanTilt" and operation == "ContinuousMove":
            request.velocity = (float(element.attrib.get("x", 0) or 0), float(element.attrib.get("y", 0) or 0))
    return request


def soap_envelope(namespace: str, operation: str, children: list[ET.Element] | None = None) -> bytes:
    envelope = ET.Element(f"{{{SOAP12}}}Envelope")
    body = ET.SubElement(envelope, f"{{{SOAP12}}}Body")
    response = ET.SubElement(body, f"{{{namespace}}}{operation}Response")
    for child in children or []:
        response.append(child)
    return ET.tostring(envelope, encoding="utf-8", xml_declaration=True)


def soap_fault(reason: str, subcode: str | None = None, code: str = "Sender") -> bytes:
    """A SOAP 1.2 fault, for example soap_fault("Not supported", "ter:ActionNotSupported").

    code is the SOAP code (Sender or Receiver). subcode is an ONVIF error name such as
    "ter:InvalidArgVal"; the "ter" prefix is bound to the ONVIF error namespace.
    """
    sub = f"<env:Subcode><env:Value>{escape(subcode)}</env:Value></env:Subcode>" if subcode else ""
    return (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        f'<env:Envelope xmlns:env="{SOAP12}" xmlns:ter="{TER}"><env:Body><env:Fault>'
        f"<env:Code><env:Value>env:{escape(code)}</env:Value>{sub}</env:Code>"
        f'<env:Reason><env:Text xml:lang="en">{escape(reason)}</env:Text></env:Reason>'
        "</env:Fault></env:Body></env:Envelope>"
    ).encode()


def rewrite_addresses(content: bytes, camera_host: str, proxy_base: str) -> bytes:
    """Point service addresses (XAddr) in camera answers back at the proxy."""
    pattern = rb"https?://" + re.escape(camera_host.encode()) + rb"(?::\d+)?"
    return re.sub(pattern, proxy_base.rstrip("/").encode(), content)
