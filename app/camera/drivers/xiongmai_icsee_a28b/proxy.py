"""What Frigate's ONVIF requests need on their way to a XiongMai (iCSee) camera.

The camera's ONVIF server is complete enough for Frigate, with one dangerous exception: RelativeMove makes it
close the connection without moving, and it then stops answering any ONVIF request for a few seconds. So the
proxy:

  * refuses RelativeMove and AbsoluteMove with a SOAP fault and never forwards them (AbsoluteMove is
    untested, and the camera has no real position to move to);
  * removes the relative and absolute PTZ spaces from the GetConfigurationOptions, GetNodes and GetNode
    answers. Frigate reads its PTZ features from GetConfigurationOptions, so it no longer offers "pt-r"
    (relative autotracking), "zoom-r" or "zoom-a" for this camera. The continuous spaces and everything else stay;
  * ends the app's own emulated move (alignment or a nudge) before it forwards ContinuousMove, Stop or GotoPreset,
    so that move's next pulse or Stop cannot undo what Frigate asked for.

Every other request, ContinuousMove, Stop and the preset calls included, goes to the camera unchanged.
"""

import logging

from fastapi import Response
from lxml import etree

from app.camera.drivers.base import ProxyContext, ProxyHooks
from app.camera.drivers.xiongmai_icsee_a28b.client import XiongMaiCameraClient
from app.camera.onvif.soap import SOAP_MEDIA_TYPE, SoapRequest, soap_fault

logger = logging.getLogger(__name__)

REFUSED = {
    "RelativeMove": "This camera's ONVIF server stops answering after a RelativeMove, so it is not forwarded. "
                    "Use ContinuousMove, or leave autotracking off.",
    "AbsoluteMove": "This camera reports no real position, so AbsoluteMove is not forwarded. Use ContinuousMove.",
}

# Members of tt:PTZSpaces that advertise moves the proxy refuses.
HIDDEN_SPACES = {
    "RelativePanTiltTranslationSpace",
    "RelativeZoomTranslationSpace",
    "AbsolutePanTiltPositionSpace",
    "AbsoluteZoomPositionSpace",
}
SPACE_ANSWERS = {"GetConfigurationOptions", "GetNodes", "GetNode"}


def hide_spaces(content: bytes) -> bytes:
    """The answer without its relative and absolute PTZ spaces. Unparsable content is returned unchanged."""
    try:
        root = etree.fromstring(content, etree.XMLParser(resolve_entities=False, no_network=True))
    except etree.XMLSyntaxError:
        return content
    hidden = [e for e in root.iter() if isinstance(e.tag, str) and etree.QName(e).localname in HIDDEN_SPACES]
    if not hidden:
        return content
    for element in hidden:
        element.getparent().remove(element)  # takes the whitespace after it along; these answers hold no text
    return etree.tostring(root, xml_declaration=content.lstrip().startswith(b"<?xml"), encoding="UTF-8")


class XiongMaiProxyHooks(ProxyHooks):
    async def intercept(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        if request.operation in REFUSED:
            logger.info("Refused %s from Frigate: the camera cannot take it", request.operation)
            return Response(soap_fault(REFUSED[request.operation], "ter:ActionNotSupported", "Receiver"), status_code=500,
                            media_type=SOAP_MEDIA_TYPE)
        return None

    def rewrite_response(self, ctx: ProxyContext, operation: str, content: bytes) -> bytes:
        if operation in SPACE_ANSWERS:
            return hide_spaces(content)
        return content

    async def continuous_move(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        await _interrupt(ctx)
        return None

    async def stop(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        await _interrupt(ctx)
        return None

    async def goto_preset(self, ctx: ProxyContext, request: SoapRequest) -> tuple[Response, bool] | None:
        await _interrupt(ctx)
        return None


async def _interrupt(ctx: ProxyContext) -> None:
    """End the app's emulated move, Stop included, so Frigate's request reaches the camera after it."""
    client = ctx.client()
    if isinstance(client, XiongMaiCameraClient):
        await client.interrupt()
