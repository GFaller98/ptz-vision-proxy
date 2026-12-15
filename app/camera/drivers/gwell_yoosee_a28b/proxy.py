"""What Frigate's ONVIF requests need on their way to a Gwell camera.

The camera answers GetProfiles, GetCapabilities, GetServices, GetStreamUri, GetDeviceInformation and
ContinuousMove. Most other PTZ requests close the TCP connection without an answer, and its
PTZConfiguration lacks the default spaces Frigate looks for. So the proxy:

  * answers GetNodes, GetNode, GetConfigurations, GetConfiguration, GetConfigurationOptions, GetStatus,
    GetServiceCapabilities and GetSystemDateAndTime itself (the answers that made Frigate offer
    pan/tilt through the old onvif-shim);
  * lists the app's virtual presets for GetPresets, and answers GotoPreset itself while the app moves
    the camera there (open loop, then fine alignment);
  * runs ContinuousMove through the client's repeat loop, so Frigate and the aligner share one
    serialised mover, and answers Stop locally by ending that loop;
  * refuses RelativeMove, AbsoluteMove, GotoHomePosition, SetHomePosition, SetPreset and RemovePreset
    with a SOAP fault instead of forwarding them;
  * adds the default PTZ spaces to GetProfiles answers, and points every service address in
    GetCapabilities and GetServices at the proxy (some units list a stale IP address there);
  * asks the camera to close the connection after each forwarded call, as the app's own calls do, so an
    idle kept-alive connection cannot hold up the next ContinuousMove;
  * turns a dropped connection into a SOAP fault, which Frigate handles better than a bare 502.
"""

import dataclasses
import datetime as dt
import re
from xml.sax.saxutils import escape, quoteattr

from fastapi import Response

from app.camera.drivers.base import ProxyContext, ProxyHooks
from app.camera.drivers.gwell_yoosee_a28b.soap import (
    PT_POSITION,
    PT_SPEED,
    PT_VELOCITY,
    augment_profiles,
    envelope,
    ptz_defaults,
)
from app.camera.onvif.soap import SOAP_MEDIA_TYPE, SoapRequest, soap_fault

# Made-up tokens for the PTZ configuration and node the camera does not describe (as in the onvif-shim).
CONFIG_TOKEN = "PTZConfigToken"
CONFIG_NAME = "PTZConfig"
NODE_TOKEN = "PTZConfigNodeToken"

REFUSED = {
    "RelativeMove": "This camera has no RelativeMove (it drops the connection). Use ContinuousMove.",
    "AbsoluteMove": "This camera has no AbsoluteMove (it drops the connection). Use ContinuousMove.",
    "GotoHomePosition": "This camera has no home position.",
    "SetHomePosition": "This camera has no home position.",
    "SetPreset": "Presets for this camera are saved in PTZ Vision Proxy (camera page, Presets).",
    "RemovePreset": "Presets for this camera are managed in PTZ Vision Proxy (camera page, Presets).",
}

_VELOCITY_SPACE = (
    f"<tt:ContinuousPanTiltVelocitySpace><tt:URI>{PT_VELOCITY}</tt:URI>"
    "<tt:XRange><tt:Min>-1</tt:Min><tt:Max>1</tt:Max></tt:XRange>"
    "<tt:YRange><tt:Min>-1</tt:Min><tt:Max>1</tt:Max></tt:YRange></tt:ContinuousPanTiltVelocitySpace>"
)


def _answer(body: str) -> Response:
    return Response(envelope(body), media_type=SOAP_MEDIA_TYPE)


def _fault(reason: str, subcode: str, code: str = "Receiver") -> Response:
    return Response(soap_fault(reason, subcode, code), status_code=500 if code == "Receiver" else 400,
                    media_type=SOAP_MEDIA_TYPE)


def _configuration(element: str) -> str:
    return (
        f'<{element} token="{CONFIG_TOKEN}"><tt:Name>{CONFIG_NAME}</tt:Name><tt:UseCount>1</tt:UseCount>'
        f"<tt:NodeToken>{NODE_TOKEN}</tt:NodeToken>{ptz_defaults()}</{element}>"
    )


def _node(element: str, presets: int) -> str:
    return (
        f'<{element} token="{NODE_TOKEN}" FixedHomePosition="false"><tt:Name>{NODE_TOKEN}</tt:Name>'
        f"<tt:SupportedPTZSpaces>{_VELOCITY_SPACE}</tt:SupportedPTZSpaces>"
        f"<tt:MaximumNumberOfPresets>{presets}</tt:MaximumNumberOfPresets>"
        f"<tt:HomeSupported>false</tt:HomeSupported></{element}>"
    )


def _utc_now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def synthesize(operation: str, ctx: ProxyContext) -> Response | None:
    """The local answer to a request the camera cannot answer, or None to forward it."""
    if operation == "GetNodes":
        return _answer(f"<tptz:GetNodesResponse>{_node('tptz:PTZNode', len(ctx.presets()))}</tptz:GetNodesResponse>")
    if operation == "GetNode":
        return _answer(f"<tptz:GetNodeResponse>{_node('tptz:PTZNode', len(ctx.presets()))}</tptz:GetNodeResponse>")
    if operation == "GetConfigurations":
        return _answer(f"<tptz:GetConfigurationsResponse>{_configuration('tptz:PTZConfiguration')}</tptz:GetConfigurationsResponse>")
    if operation == "GetConfiguration":
        return _answer(f"<tptz:GetConfigurationResponse>{_configuration('tptz:PTZConfiguration')}</tptz:GetConfigurationResponse>")
    if operation == "GetConfigurationOptions":
        return _answer(
            "<tptz:GetConfigurationOptionsResponse><tptz:PTZConfigurationOptions><tt:Spaces>"
            f"{_VELOCITY_SPACE}<tt:PanTiltSpeedSpace><tt:URI>{PT_SPEED}</tt:URI>"
            "<tt:XRange><tt:Min>0</tt:Min><tt:Max>1</tt:Max></tt:XRange></tt:PanTiltSpeedSpace></tt:Spaces>"
            "<tt:PTZTimeout><tt:Min>PT1S</tt:Min><tt:Max>PT60S</tt:Max></tt:PTZTimeout>"
            "</tptz:PTZConfigurationOptions></tptz:GetConfigurationOptionsResponse>"
        )
    if operation == "GetStatus":
        moving = bool(getattr(ctx.client(), "moving", False))
        return _answer(
            "<tptz:GetStatusResponse><tptz:PTZStatus>"
            f'<tt:Position><tt:PanTilt x="0" y="0" space="{PT_POSITION}"/></tt:Position>'
            f"<tt:MoveStatus><tt:PanTilt>{'MOVING' if moving else 'IDLE'}</tt:PanTilt></tt:MoveStatus>"
            f"<tt:UtcTime>{_utc_now().strftime('%Y-%m-%dT%H:%M:%SZ')}</tt:UtcTime>"
            "</tptz:PTZStatus></tptz:GetStatusResponse>"
        )
    if operation == "GetServiceCapabilities":
        return _answer(
            '<tptz:GetServiceCapabilitiesResponse><tptz:Capabilities EFlip="false" Reverse="false" '
            'GetCompatibleConfigurations="false" MoveStatus="true" StatusPosition="false"/>'
            "</tptz:GetServiceCapabilitiesResponse>"
        )
    if operation == "GetSystemDateAndTime":
        now = _utc_now()
        return _answer(
            "<tds:GetSystemDateAndTimeResponse><tds:SystemDateAndTime><tt:DateTimeType>NTP</tt:DateTimeType>"
            "<tt:DaylightSavings>false</tt:DaylightSavings><tt:TimeZone><tt:TZ>UTC</tt:TZ></tt:TimeZone>"
            f"<tt:UTCDateTime><tt:Time><tt:Hour>{now.hour}</tt:Hour><tt:Minute>{now.minute}</tt:Minute>"
            f"<tt:Second>{now.second}</tt:Second></tt:Time><tt:Date><tt:Year>{now.year}</tt:Year>"
            f"<tt:Month>{now.month}</tt:Month><tt:Day>{now.day}</tt:Day></tt:Date></tt:UTCDateTime>"
            "</tds:SystemDateAndTime></tds:GetSystemDateAndTimeResponse>"
        )
    if operation == "GetPresets":
        presets = "".join(f"<tptz:Preset token={quoteattr(p.token)}><tt:Name>{escape(p.name)}</tt:Name></tptz:Preset>"
                          for p in ctx.presets())
        return _answer(f"<tptz:GetPresetsResponse>{presets}</tptz:GetPresetsResponse>")
    if operation in REFUSED:
        return _fault(REFUSED[operation], "ter:ActionNotSupported")
    return None


class GwellProxyHooks(ProxyHooks):
    async def intercept(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        if request.operation == "ContinuousMove":
            return await self.continuous_move(ctx, request)
        if request.operation == "Stop":
            return await self.stop(ctx, request)
        if request.operation == "GotoPreset":
            return (await self.goto_preset(ctx, request))[0]
        return synthesize(request.operation, ctx)

    def rewrite_request(self, ctx: ProxyContext, request: SoapRequest) -> SoapRequest:
        return dataclasses.replace(request, headers={**request.headers, "connection": "close"})

    def rewrite_response(self, ctx: ProxyContext, operation: str, content: bytes) -> bytes:
        if operation == "GetProfiles":
            return augment_profiles(content)
        if operation in ("GetCapabilities", "GetServices"):
            # The camera ignores the path, so any ONVIF address may point at the proxy, whatever host it names.
            base = ctx.proxy_base.rstrip("/").encode()
            return re.sub(rb"https?://[^/\s\"'<>]+/onvif/", base + b"/onvif/", content)
        return content

    async def continuous_move(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        """Drive the move through the client's repeat loop. The client builds the body the camera
        parses, so Frigate's own body (Zeep's inline PanTilt namespace) never reaches the camera.
        """
        if request.velocity is None:
            return _fault("ContinuousMove needs a PanTilt velocity", "ter:InvalidArgVal", "Sender")
        await ctx.client().continuous_move(*request.velocity)  # a zero velocity stops
        return _answer("<tptz:ContinuousMoveResponse/>")

    async def stop(self, ctx: ProxyContext, request: SoapRequest) -> Response | None:
        await ctx.client().stop()  # never sent to the camera: it drops the connection on Stop
        return _answer("<tptz:StopResponse/>")

    async def goto_preset(self, ctx: ProxyContext, request: SoapRequest) -> tuple[Response, bool] | None:
        """Answer at once and leave the move to the app (camera_moved=False)."""
        if not any(p.token == request.preset_token for p in ctx.presets()):
            return _fault(f"No preset with token {request.preset_token!r}", "ter:NoToken", "Sender"), True
        return _answer("<tptz:GotoPresetResponse/>"), False

    def upstream_error(self, ctx: ProxyContext, request: SoapRequest, error: Exception) -> Response | None:
        return _fault(f"{request.operation} is not available on this camera ({error or type(error).__name__})",
                      "ter:ActionNotSupported")
