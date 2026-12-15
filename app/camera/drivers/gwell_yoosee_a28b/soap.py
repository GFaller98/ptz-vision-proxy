"""The SOAP dialect the Gwell ONVIF server (Yoosee A28b and other Gwell IPC firmware) understands.

The camera's parser is fragile. It reads the x/y attributes of PanTilt only when PanTilt's namespace is
declared on the Envelope. Zeep, which Frigate uses, declares it on the element itself:

    <ns1:PanTilt xmlns:ns1="http://www.onvif.org/ver10/schema" x="-0.5" y="0"/>

The camera answers 200 to that and the motor never turns. Every envelope built here therefore declares
all namespaces on the root and writes the velocity as tt:PanTilt.
"""

import base64
import datetime as dt
import hashlib
import os
import re
from xml.sax.saxutils import escape

from app.camera.onvif.soap import SOAP12, TDS, TPTZ, TRT, TT

NAMESPACES = f'xmlns:s="{SOAP12}" xmlns:tds="{TDS}" xmlns:trt="{TRT}" xmlns:tptz="{TPTZ}" xmlns:tt="{TT}"'

PT_VELOCITY = "http://www.onvif.org/ver10/tptz/PanTiltSpaces/VelocityGenericSpace"
PT_SPEED = "http://www.onvif.org/ver10/tptz/PanTiltSpaces/GenericSpeedSpace"
PT_POSITION = "http://www.onvif.org/ver10/tptz/PanTiltSpaces/PositionGenericSpace"

WSSE = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"
WSU = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd"
PASSWORD_DIGEST = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest"
BASE64 = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary"

_PREFIX = rb"(?:[A-Za-z0-9_.-]+:)?"


def envelope(body: str, header: str = "") -> bytes:
    """A SOAP 1.2 envelope with every namespace declared on the root."""
    return (
        f'<?xml version="1.0" encoding="UTF-8"?><s:Envelope {NAMESPACES}>{header}'
        f"<s:Body>{body}</s:Body></s:Envelope>"
    ).encode()


def wsse_header(username: str, password: str, now: dt.datetime | None = None, nonce: bytes | None = None) -> str:
    """WS-Security UsernameToken with PasswordDigest = Base64(SHA1(nonce + created + password)).

    The camera does not check it (any password, or none, is accepted), but it is harmless and keeps
    the requests correct for firmware that might.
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


def continuous_move_body(token: str, x: float | str, y: float | str) -> str:
    """The body of a ContinuousMove. Numbers are written with two decimals, strings as given."""
    # round() + 0.0 turns -0.0 (and -0.004) into 0.0, so a zero is never written "-0.00".
    x, y = (f"{round(v, 2) + 0.0:.2f}" if isinstance(v, float | int) else v for v in (x, y))
    return (
        f"<tptz:ContinuousMove><tptz:ProfileToken>{escape(token)}</tptz:ProfileToken>"
        f'<tptz:Velocity><tt:PanTilt x="{escape(x)}" y="{escape(y)}"/></tptz:Velocity></tptz:ContinuousMove>'
    )


def parse_continuous_move(body: bytes) -> tuple[str, str, str]:
    """ProfileToken and the PanTilt x/y strings of any ContinuousMove, whatever its prefixes.

    Raises ValueError when the body has no PanTilt velocity with both x and y.
    """
    token = re.search(rb"<" + _PREFIX + rb"ProfileToken>([^<]*)</", body)
    pan_tilt = re.search(rb"<" + _PREFIX + rb"PanTilt\b([^>]*?)/?>", body)
    if not pan_tilt:
        raise ValueError("ContinuousMove without PanTilt velocity")
    attributes = dict(re.findall(rb'\b([xy])="([^"]*)"', pan_tilt.group(1)))
    if b"x" not in attributes or b"y" not in attributes:
        raise ValueError("PanTilt without x and y")
    return (token.group(1).decode() if token else ""), attributes[b"x"].decode(), attributes[b"y"].decode()


def canonical_continuous_move(body: bytes) -> bytes:
    """Rebuild any ContinuousMove (Zeep's included) in the dialect the camera parses.

    Keeps ProfileToken and the PanTilt x/y values as written, drops every header (WS-Security included,
    the camera ignores it) and declares the namespaces on the Envelope only.
    """
    token, x, y = parse_continuous_move(body)
    return envelope(continuous_move_body(token, x, y))


def operation_name(body: bytes) -> str:
    """The first element inside the SOAP Body, without its prefix."""
    match = re.search(rb"<" + _PREFIX + rb"Body[^>]*>\s*<" + _PREFIX + rb"([A-Za-z0-9_]+)", body)
    return match.group(1).decode() if match else ""


def ptz_defaults(prefix: str = "tt") -> str:
    """The Default*Space elements Frigate needs in a PTZConfiguration before it enables pan/tilt."""
    p = f"{prefix}:" if prefix else ""
    return (
        f"<{p}DefaultContinuousPanTiltVelocitySpace>{PT_VELOCITY}</{p}DefaultContinuousPanTiltVelocitySpace>"
        f'<{p}DefaultPTZSpeed><{p}PanTilt x="1" y="1" space="{PT_SPEED}"/></{p}DefaultPTZSpeed>'
        f"<{p}DefaultPTZTimeout>PT5S</{p}DefaultPTZTimeout>"
    )


def augment_profiles(xml: bytes) -> bytes:
    """Add the default PTZ spaces after NodeToken in every PTZConfiguration that lacks them.

    The camera's GetProfiles answer has a PTZConfiguration with only Name, UseCount and NodeToken, so
    Frigate rejects every profile and never offers pan/tilt.
    """
    def fix(match: re.Match) -> bytes:
        block = match.group(0)
        if b"DefaultContinuousPanTiltVelocitySpace" in block:
            return block
        node = re.search(rb"</(" + _PREFIX + rb")NodeToken>", block)
        if not node:
            return block
        prefix = node.group(1).decode().rstrip(":")
        return block[:node.end()] + ptz_defaults(prefix).encode() + block[node.end():]

    return re.sub(rb"<" + _PREFIX + rb"PTZConfiguration\b.*?</" + _PREFIX + rb"PTZConfiguration>", fix, xml, flags=re.S)
