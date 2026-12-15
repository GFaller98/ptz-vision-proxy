"""SOAP requests and safe parsing for camera detection (app/camera/detect.py).

envelope() and wsse_header() write the same dialect as the Gwell driver's soap.py: every namespace on the root
element, which every camera tested so far accepts, the fragile Gwell parser included. They are copied here
instead of imported because importing the driver package loads the app settings and the database, which the
detection command line does not need.
TODO: let app/camera/drivers/gwell_yoosee_a28b/soap.py import these two from here.
"""

import base64
import datetime as dt
import hashlib
import os
from collections.abc import Iterator
from xml.sax.saxutils import escape

from lxml import etree

from app.camera.onvif.soap import SOAP12, TDS, TRT, TT

__all__ = [
    "MAX_RESPONSE_BYTES", "ProbeXmlError", "device_information", "envelope", "fault_reason", "get_capabilities",
    "get_device_information", "get_profiles", "get_stream_uri", "get_system_date_and_time", "is_envelope",
    "is_not_authorized",
    "media_xaddr", "parse", "profiles", "stream_uri", "system_clock", "wsse_header",
]

MAX_RESPONSE_BYTES = 64 * 1024

# No DTDs, no entity expansion, no network: camera answers are untrusted input.
_PARSER = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False, huge_tree=False,
                          remove_comments=True, remove_pis=True)


NAMESPACES = f'xmlns:s="{SOAP12}" xmlns:tds="{TDS}" xmlns:trt="{TRT}" xmlns:tt="{TT}"'
WSSE = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"
WSU = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd"
PASSWORD_DIGEST = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest"
BASE64 = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary"


def envelope(body: str, header: str = "") -> bytes:
    """A SOAP 1.2 envelope with every namespace declared on the root."""
    return (
        f'<?xml version="1.0" encoding="UTF-8"?><s:Envelope {NAMESPACES}>{header}'
        f"<s:Body>{body}</s:Body></s:Envelope>"
    ).encode()


def wsse_header(username: str, password: str, now: dt.datetime | None = None, nonce: bytes | None = None) -> str:
    """WS-Security UsernameToken with PasswordDigest = Base64(SHA1(nonce + created + password)).

    now is the camera's clock (ours plus the offset GetSystemDateAndTime reported): cameras refuse tokens
    created too far from their own time.
    """
    nonce = os.urandom(16) if nonce is None else nonce
    created = (now or dt.datetime.now(dt.UTC)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    digest = base64.b64encode(hashlib.sha1(nonce + created.encode() + password.encode()).digest()).decode()
    return (
        f'<s:Header><wsse:Security xmlns:wsse="{WSSE}" xmlns:wsu="{WSU}"><wsse:UsernameToken>'
        f"<wsse:Username>{escape(username)}</wsse:Username>"
        f'<wsse:Password Type="{PASSWORD_DIGEST}">{digest}</wsse:Password>'
        f'<wsse:Nonce EncodingType="{BASE64}">{base64.b64encode(nonce).decode()}</wsse:Nonce>'
        f"<wsu:Created>{created}</wsu:Created></wsse:UsernameToken></wsse:Security></s:Header>"
    )


class ProbeXmlError(ValueError):
    """The answer is not XML, or too large."""


def get_device_information() -> bytes:
    return envelope("<tds:GetDeviceInformation/>")


def get_system_date_and_time() -> bytes:
    return envelope("<tds:GetSystemDateAndTime/>")


def get_capabilities(header: str = "") -> bytes:
    return envelope("<tds:GetCapabilities><tds:Category>Media</tds:Category></tds:GetCapabilities>", header)


def get_profiles(header: str = "") -> bytes:
    return envelope("<trt:GetProfiles/>", header)


def get_stream_uri(token: str, header: str = "") -> bytes:
    return envelope(
        "<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream>"
        "<tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup>"
        f"<trt:ProfileToken>{escape(token)}</trt:ProfileToken></trt:GetStreamUri>",
        header,
    )


def parse(content: bytes) -> etree._Element:
    if len(content) > MAX_RESPONSE_BYTES:
        raise ProbeXmlError("answer too large")
    try:
        root = etree.fromstring(content, _PARSER)
    except etree.XMLSyntaxError as exc:
        raise ProbeXmlError("not XML") from exc
    if root is None:
        raise ProbeXmlError("not XML")
    return root


def _local(element: etree._Element) -> str:
    tag = element.tag
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _iter(root: etree._Element, name: str) -> Iterator[etree._Element]:
    return (e for e in root.iter() if _local(e) == name)


def _text(root: etree._Element, name: str) -> str | None:
    element = next(_iter(root, name), None)
    if element is None or element.text is None:
        return None
    return element.text.strip() or None


def is_envelope(root: etree._Element) -> bool:
    return _local(root) == "Envelope"


def fault_reason(root: etree._Element) -> str | None:
    """The fault's subcode and reason text, or None when the answer is not a fault."""
    fault = next(_iter(root, "Fault"), None)
    if fault is None:
        return None
    return " ".join(t.strip() for t in fault.itertext() if t.strip())


def is_not_authorized(root: etree._Element) -> bool:
    reason = (fault_reason(root) or "").lower()
    return any(word in reason for word in ("notauthorized", "not authorized", "unauthorized", "authority",
                                           "sender not authorized", "authentication", "password"))


def device_information(root: etree._Element) -> dict[str, str] | None:
    """Manufacturer, model, firmware and hardware id. SerialNumber is never read."""
    if next(_iter(root, "GetDeviceInformationResponse"), None) is None:
        return None
    fields = {"manufacturer": "Manufacturer", "model": "Model", "firmware": "FirmwareVersion",
              "hardware_id": "HardwareId"}
    return {key: value for key, tag in fields.items() if (value := _text(root, tag)) is not None}


def system_clock(root: etree._Element) -> dt.datetime | None:
    """The camera's UTC clock from GetSystemDateAndTime."""
    utc = next(_iter(root, "UTCDateTime"), None)
    if utc is None:
        return None
    try:
        parts = {k: int(_text(utc, k) or "") for k in ("Year", "Month", "Day", "Hour", "Minute", "Second")}
        return dt.datetime(parts["Year"], parts["Month"], parts["Day"], parts["Hour"], parts["Minute"],
                           parts["Second"], tzinfo=dt.UTC)
    except ValueError:
        return None


def media_xaddr(root: etree._Element) -> str | None:
    media = next(_iter(root, "Media"), None)
    return _text(media, "XAddr") if media is not None else None


def profiles(root: etree._Element) -> list[tuple[str, int | None, int | None]]:
    """(token, width, height) per media profile."""
    found = []
    for profile in _iter(root, "Profiles"):
        token = profile.get("token")
        if not token:
            continue
        encoder = next(_iter(profile, "VideoEncoderConfiguration"), None)
        resolution = next(_iter(encoder, "Resolution"), None) if encoder is not None else None
        width = height = None
        if resolution is not None:
            try:
                width, height = int(_text(resolution, "Width") or ""), int(_text(resolution, "Height") or "")
            except ValueError:
                width = height = None
        found.append((token, width, height))
    return found


def stream_uri(root: etree._Element) -> str | None:
    media_uri = next(_iter(root, "MediaUri"), None)
    return _text(media_uri, "Uri") if media_uri is not None else None
