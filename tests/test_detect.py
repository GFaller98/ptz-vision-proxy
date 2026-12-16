"""Camera detection against fake ONVIF cameras (httpx.MockTransport). Nothing here opens a network connection."""

import asyncio
import base64
import datetime as dt
import functools
import hashlib
import json
import logging
import re
from dataclasses import dataclass, field
from pathlib import Path

import httpx
import pytest

from app.api import schemas_out as out
from app.camera import detect as detection
from app.camera.detect import DetectError
from app.main import app

FIXTURES = Path(__file__).parent / "fixtures" / "onvif"
PASSWORD = "PASSWORD-for-tests-7f3a"
SOAP = "application/soap+xml; charset=utf-8"


def envelope(body: str) -> bytes:
    return ('<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" '
            'xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" '
            'xmlns:tt="http://www.onvif.org/ver10/schema" xmlns:ter="http://www.onvif.org/ver10/error">'
            f"<s:Body>{body}</s:Body></s:Envelope>").encode()


NOT_AUTHORIZED = envelope(
    "<s:Fault><s:Code><s:Value>s:Sender</s:Value><s:Subcode><s:Value>ter:NotAuthorized</s:Value></s:Subcode>"
    "</s:Code><s:Reason><s:Text xml:lang=\"en\">Sender not Authorized</s:Text></s:Reason></s:Fault>")


@dataclass
class FakeCamera:
    """One ONVIF device. auth: "none" (Gwell), "ws_security" (Tapo, iCSee) or "digest"."""

    fixture: str
    auth: str = "none"
    password: str = PASSWORD
    clock_skew: dt.timedelta = dt.timedelta(hours=-3)  # the camera's clock runs 3 h behind
    profiles: list[tuple[str, int, int, str]] = field(default_factory=list)  # token, width, height, uri
    requests: list[httpx.Request] = field(default_factory=list)

    def now(self) -> dt.datetime:
        return dt.datetime.now(dt.UTC) + self.clock_skew

    def ws_ok(self, body: str) -> bool:
        fields = {k: re.search(rf"<wsse:{k}[^>]*>([^<]*)<", body) for k in ("Username", "Password", "Nonce")}
        created = re.search(r"<wsu:Created>([^<]*)<", body)
        if not all(fields.values()) or not created:
            return False
        nonce = base64.b64decode(fields["Nonce"].group(1))
        digest = base64.b64encode(hashlib.sha1(nonce + created.group(1).encode() + self.password.encode()).digest())
        when = dt.datetime.strptime(created.group(1), "%Y-%m-%dT%H:%M:%S.000Z").replace(tzinfo=dt.UTC)
        return digest.decode() == fields["Password"].group(1) and abs(when - self.now()) < dt.timedelta(minutes=5)

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        body = request.content.decode()
        operation = re.search(r"<s:Body><\w+:(\w+)", body).group(1)
        if operation == "GetSystemDateAndTime":
            n = self.now()
            return httpx.Response(200, headers={"content-type": SOAP}, content=envelope(
                "<tds:GetSystemDateAndTimeResponse><tds:SystemDateAndTime><tt:UTCDateTime>"
                f"<tt:Time><tt:Hour>{n.hour}</tt:Hour><tt:Minute>{n.minute}</tt:Minute><tt:Second>{n.second}</tt:Second></tt:Time>"
                f"<tt:Date><tt:Year>{n.year}</tt:Year><tt:Month>{n.month}</tt:Month><tt:Day>{n.day}</tt:Day></tt:Date>"
                "</tt:UTCDateTime></tds:SystemDateAndTime></tds:GetSystemDateAndTimeResponse>"))
        if self.auth == "digest":
            header = request.headers.get("authorization", "")
            if not header.startswith("Digest "):
                return httpx.Response(401, headers={"www-authenticate": 'Digest realm="cam", nonce="abc", qop="auth"'})
            if not self._digest_ok(request, header):
                return httpx.Response(401, headers={"www-authenticate": 'Digest realm="cam", nonce="abc", qop="auth"'})
        elif self.auth == "ws_security" and not self.ws_ok(body):
            return httpx.Response(400, headers={"content-type": SOAP}, content=NOT_AUTHORIZED)
        if operation == "GetDeviceInformation":
            return httpx.Response(200, headers={"content-type": SOAP},
                                  content=(FIXTURES / f"{self.fixture}.device_info.xml").read_bytes())
        if operation == "GetCapabilities":
            return httpx.Response(200, content=envelope(
                "<tds:GetCapabilitiesResponse><tds:Capabilities><tt:Media>"
                "<tt:XAddr>http://198.51.100.9:9999/onvif/media_service</tt:XAddr>"
                "</tt:Media></tds:Capabilities></tds:GetCapabilitiesResponse>"))
        if operation == "GetProfiles":
            assert request.url.path == "/onvif/media_service"  # path from XAddr, host and port ignored
            profiles = "".join(
                f'<trt:Profiles token="{t}"><tt:VideoEncoderConfiguration><tt:Resolution><tt:Width>{w}</tt:Width>'
                f"<tt:Height>{h}</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration></trt:Profiles>"
                for t, w, h, _ in self.profiles)
            return httpx.Response(200, content=envelope(f"<trt:GetProfilesResponse>{profiles}</trt:GetProfilesResponse>"))
        if operation == "GetStreamUri":
            token = re.search(r"<trt:ProfileToken>([^<]*)<", body).group(1)
            uri = next(u for t, _, _, u in self.profiles if t == token)
            return httpx.Response(200, content=envelope(
                f"<trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>{uri}</tt:Uri></trt:MediaUri></trt:GetStreamUriResponse>"))
        return httpx.Response(400, content=envelope("<s:Fault><s:Reason><s:Text>no</s:Text></s:Reason></s:Fault>"))

    def _digest_ok(self, request: httpx.Request, header: str) -> bool:
        parts = dict(re.findall(r'(\w+)="?([^",]*)"?', header))
        ha1 = hashlib.md5(f"{parts['username']}:cam:{self.password}".encode()).hexdigest()
        ha2 = hashlib.md5(f"{request.method}:{parts['uri']}".encode()).hexdigest()
        expected = hashlib.md5(f"{ha1}:abc:{parts['nc']}:{parts['cnonce']}:auth:{ha2}".encode()).hexdigest()
        return parts["response"] == expected

    def authenticated_requests(self) -> int:
        return sum(1 for r in self.requests
                   if b"wsse:Security" in r.content or r.headers.get("authorization", "").startswith("Digest "))


class Network:
    """Ports of one address: a FakeCamera, "refused", "timeout" or "hang". Everything else is refused."""

    def __init__(self, ports: dict[int, object], rtsp_open: bool = True):
        self.ports = ports
        self.rtsp_open = rtsp_open
        self.urls: list[str] = []

    async def handler(self, request: httpx.Request) -> httpx.Response:
        self.urls.append(str(request.url))
        behaviour = self.ports.get(request.url.port or 80, "refused")
        if behaviour == "refused":
            raise httpx.ConnectError("refused", request=request)
        if behaviour == "timeout":
            raise httpx.ConnectTimeout("timeout", request=request)
        if behaviour == "hang":
            await asyncio.sleep(3600)
        if behaviour == "http":
            return httpx.Response(200, html="<html>router login</html>")
        return behaviour.handle(request)

    async def tcp_check(self, ip: str, port: int, timeout: float) -> bool:
        assert port == detection.RTSP_PORT
        if not self.rtsp_open:
            raise ConnectionRefusedError
        return True

    def options(self) -> dict:
        return {"transport": httpx.MockTransport(self.handler), "tcp_check": self.tcp_check}


def candidate_ids(result: dict) -> list[str]:
    return [c["catalog_id"] for c in result["candidates"]]


def probe_for(result: dict, port: int) -> dict:
    return next(p for p in result["probes"] if p["port"] == port)


async def test_gwell_answers_without_credentials():
    camera = FakeCamera("gwell_yoosee_e27", profiles=[
        ("main", 1280, 720, "rtsp://admin:secret@192.0.2.30:554/onvif1"),
        ("sub", 640, 360, "rtsp://192.0.2.30:554/onvif2")])
    net = Network({5000: camera})
    result = await detection.detect("192.0.2.30", **net.options())
    out.DetectOut.model_validate(result)
    assert candidate_ids(result)[:2] == ["gwell_yoosee_e27", "gwell_yoosee_a28b"]
    best = result["candidates"][0]
    assert best["confidence"] == "high"
    assert any("33.00.25" in r for r in best["reasons"])
    assert probe_for(result, 5000) == {"port": 5000, "result": "onvif", "auth": "ignored", "ms": probe_for(result, 5000)["ms"]}
    assert probe_for(result, 554)["result"] == "open"
    assert result["device"] == {"manufacturer": "Technology", "model": "IPC", "firmware": "33.00.25",
                                "hardware_id": "Ver 2.1"}
    prefill = best["prefill"]
    assert prefill["adapter_type"] == "gwell_yoosee_e27" and prefill["onvif_port"] == 5000
    assert prefill["settle_min_seconds"] == 5.0
    # The app cannot read Gwell RTSP itself: no stream URL is suggested, the streams are listed for go2rtc.
    assert prefill["stream"] is None
    assert [s["url"] for s in prefill["streams"]] == ["rtsp://192.0.2.30:554/onvif1", "rtsp://192.0.2.30:554/onvif2"]
    assert camera.authenticated_requests() == 0
    assert "SerialNumber" not in json.dumps(result)


async def test_tapo_signs_in_with_ws_security_after_a_not_authorized_fault(caplog):
    caplog.set_level(logging.DEBUG)
    camera = FakeCamera("tplink_tapo", auth="ws_security", profiles=[
        ("profile_1", 2880, 1620, "rtsp://192.0.2.40:554/stream1"),
        ("profile_2", 640, 360, "rtsp://192.0.2.40:554/stream2")])
    net = Network({2020: camera})
    result = await detection.detect("192.0.2.40", "admin", PASSWORD, **net.options())
    out.DetectOut.model_validate(result)
    assert candidate_ids(result)[0] == "tplink_tapo"
    best = result["candidates"][0]
    assert best["confidence"] == "medium"  # the Tapo fingerprint is not verified on hardware yet
    assert probe_for(result, 2020)["auth"] == "ws_security"
    assert best["prefill"]["stream"] == {"url": "rtsp://192.0.2.40:554/stream1", "needs_credentials": True,
                                         "source": "camera"}
    assert result["warnings"] == []
    text = json.dumps(result) + caplog.text + " ".join(net.urls)
    assert PASSWORD not in text and "admin" not in caplog.text


async def test_wrong_password_stops_after_two_attempts():
    camera = FakeCamera("xiongmai_icsee_a28b", auth="ws_security")
    net = Network({8899: camera})
    result = await detection.detect("192.0.2.50", "admin", "wrong", **net.options())
    assert camera.authenticated_requests() <= detection.MAX_AUTH_ATTEMPTS
    assert probe_for(result, 8899)["result"] == "auth_required"
    assert any("credentials rejected" in w for w in result["warnings"])
    assert candidate_ids(result) == ["xiongmai_icsee_a28b"]  # the port alone still points at it, weakly
    assert result["candidates"][0]["confidence"] == "low"


async def test_no_credentials_asks_for_the_account():
    net = Network({8899: FakeCamera("xiongmai_icsee_a28b", auth="ws_security")})
    result = await detection.detect("192.0.2.50", **net.options())
    assert any("asks for the camera account" in w for w in result["warnings"])
    assert result["device"] is None


async def test_timeout_on_one_port_and_an_answer_on_another():
    camera = FakeCamera("xiongmai_icsee_a28b", auth="ws_security", profiles=[
        ("000", 2304, 2592, "rtsp://192.0.2.60:554/cam/realmonitor?channel=0&subtype=0")])
    net = Network({2020: "timeout", 80: "http", 8899: camera}, rtsp_open=False)
    result = await detection.detect("192.0.2.60", "admin", PASSWORD, **net.options())
    assert probe_for(result, 2020)["result"] == "timeout"
    assert probe_for(result, 80)["result"] == "not_onvif"
    assert probe_for(result, 554)["result"] == "closed"
    best = result["candidates"][0]
    assert best["catalog_id"] == "xiongmai_icsee_a28b" and best["confidence"] == "high"
    assert "Stacked dual-lens picture" in best["reasons"]
    assert best["prefill"]["stream"]["url"] == "rtsp://192.0.2.60:554/cam/realmonitor?channel=0&subtype=0"


async def test_digest_cameras_get_one_digest_attempt():
    camera = FakeCamera("xiongmai_icsee_a28b", auth="digest")
    net = Network({8899: camera})
    result = await detection.detect("192.0.2.70", "admin", PASSWORD, **net.options())
    assert probe_for(result, 8899)["auth"] == "digest"
    assert candidate_ids(result)[0] == "xiongmai_icsee_a28b"


async def test_unknown_onvif_camera_offers_the_generic_entry():
    net = Network({8080: FakeCamera("tplink_tapo", auth="ws_security")})
    result = await detection.detect("192.0.2.80", "admin", "wrong", port=8080, **net.options())
    assert candidate_ids(result) == ["onvif_generic"]


async def test_typed_port_is_probed_and_rtsp_is_never_probed_as_http():
    net = Network({})
    result = await detection.detect("192.0.2.90", port=10080, **net.options())
    ports = [p["port"] for p in result["probes"]]
    assert ports == [2020, 5000, 8899, 80, 8000, 8080, 10080, 554]
    assert not any(":554/" in u for u in net.urls)
    assert result["candidates"] == []
    assert any("no answer" in w for w in result["warnings"])


@pytest.mark.parametrize("host", ["127.0.0.1", "::1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "240.0.0.1",
                                  "::ffff:127.0.0.1"])
async def test_refused_addresses(host):
    net = Network({})
    with pytest.raises(DetectError) as error:
        await detection.detect(host, **net.options())
    assert error.value.status == 422
    assert net.urls == []


async def test_public_addresses_need_the_setting():
    net = Network({})
    with pytest.raises(DetectError) as error:
        await detection.detect("8.8.8.8", **net.options())
    assert error.value.status == 403 and "DETECT_ALLOW_PUBLIC" in error.value.message
    result = await detection.detect("8.8.8.8", allow_public=True, **net.options())
    assert result["host"] == "8.8.8.8"


@pytest.mark.parametrize("host", ["192.168.255.254", "10.255.255.254", "172.31.255.254", "169.254.255.254", "fd00::1", "fe80::1"])
async def test_lan_addresses_are_accepted(host):
    detection.check_address(host, allow_public=False)


async def test_a_name_is_resolved_once_and_checked():
    async def resolver(name: str) -> str:
        return {"camera.lan": "192.0.2.30", "evil.example": "127.0.0.1"}[name]

    net = Network({5000: FakeCamera("gwell_yoosee_a28b")})
    with pytest.raises(DetectError):
        await detection.detect("evil.example", resolver=resolver, **net.options())
    result = await detection.detect("camera.lan", resolver=resolver, **net.options())
    assert result["host"] == "camera.lan"
    assert result["candidates"][0]["prefill"]["onvif_host"] == "camera.lan"
    assert net.urls and all(httpx.URL(u).host == "192.0.2.30" for u in net.urls)


async def test_one_detection_at_a_time():
    arrived = asyncio.Event()
    release = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        arrived.set()
        await release.wait()
        raise httpx.ConnectError("refused", request=request)

    async def tcp_check(ip, port, timeout):
        return True

    first = asyncio.create_task(detection.detect("192.0.2.30", transport=httpx.MockTransport(handler),
                                                 tcp_check=tcp_check))
    await arrived.wait()
    with pytest.raises(DetectError) as error:
        await detection.detect("192.0.2.31", transport=httpx.MockTransport(handler), tcp_check=tcp_check)
    assert error.value.status == 429
    release.set()
    await first
    await detection.detect("192.0.2.31", **Network({}).options())  # free again


async def test_total_time_budget():
    assert detection.BUDGET_SECONDS == 8
    assert (detection.CONNECT_TIMEOUT, detection.READ_TIMEOUT) == (1.0, 2.5)
    net = Network({p: "hang" for p in (2020, 5000, 8899, 80, 8000, 8080)})
    loop = asyncio.get_running_loop()
    started = loop.time()
    result = await detection.detect("192.0.2.30", budget=0.3, **net.options())
    assert loop.time() - started < 2
    assert any("timeout" in w for w in result["warnings"])
    assert {p["result"] for p in result["probes"] if p["port"] != 554} == {"timeout"}


async def test_large_answers_are_cut_off():
    class Huge(FakeCamera):
        def handle(self, request):
            return httpx.Response(200, content=b"<a>" + b"x" * (detection.soap.MAX_RESPONSE_BYTES + 10) + b"</a>")

    result = await detection.detect("192.0.2.30", **Network({5000: Huge("gwell_yoosee_a28b")}).options())
    assert probe_for(result, 5000)["result"] == "not_onvif"


def test_entities_are_not_expanded():
    xml = (b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>'
           b'<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><GetDeviceInformationResponse>'
           b"<Manufacturer>&e;</Manufacturer></GetDeviceInformationResponse></s:Body></s:Envelope>")
    device = detection.soap.device_information(detection.soap.parse(xml))
    assert "root:" not in json.dumps(device)


def test_stream_uris_lose_their_credentials():
    assert detection.strip_userinfo("rtsp://admin:pw@192.0.2.1:554/a?b=1", "cam.lan") == "rtsp://cam.lan:554/a?b=1"
    assert detection.strip_userinfo("rtsp://192.0.2.1/x") == "rtsp://192.0.2.1/x"
    assert detection.strip_userinfo("http://192.0.2.1/x") is None


def test_cli_fixture_is_sanitized():
    raw = (b"<tds:SerialNumber>ABC123456</tds:SerialNumber><tds:HardwareId>AA:BB:CC:DD:EE:FF</tds:HardwareId>"
           b"<x>10.1.2.3</x>")
    clean = detection.sanitize_fixture(raw)
    assert b"ABC123456" not in clean and b"AA:BB" not in clean and b"10.1.2.3" not in clean
    block = detection.fingerprint_block({"manufacturer": "H264", "firmware": "V5.07.X02.1"})
    assert block["firmware"]["regex"] == r"^V5\.07\.X02\.1$"


async def test_detect_route(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    net = Network({5000: FakeCamera("gwell_yoosee_a28b")})
    monkeypatch.setattr(detection, "detect", functools.partial(detection.detect, **net.options()))
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local") as client:
        assert (await client.post("/api/cameras/detect", json={"host": "192.0.2.30"})).status_code == 401
        await client.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        response = await client.post("/api/cameras/detect",
                                     json={"host": "192.0.2.30", "username": "admin", "password": PASSWORD})
        assert response.status_code == 200, response.text
        assert response.json()["candidates"][0]["catalog_id"] == "gwell_yoosee_a28b"
        assert PASSWORD not in response.text and PASSWORD not in caplog.text
        refused = await client.post("/api/cameras/detect", json={"host": "127.0.0.1"})
        assert refused.status_code == 422 and "loopback" in refused.json()["detail"]
        assert (await client.post("/api/cameras/detect", json={"host": ""})).status_code == 422


def test_probe_envelopes_match_the_gwell_dialect():
    import datetime as dt

    from app.camera.drivers.gwell_yoosee_a28b import soap as gwell
    from app.camera.onvif import probe_soap

    body = "<tds:GetDeviceInformation/>"
    assert probe_soap.envelope(body).replace(b' xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"', b"") == \
        gwell.envelope(body).replace(b' xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"', b"")
    when = dt.datetime(2026, 1, 2, 3, 4, 5, tzinfo=dt.UTC)
    assert probe_soap.wsse_header("admin", "PASSWORD", when, b"0" * 16) == \
        gwell.wsse_header("admin", "PASSWORD", when, b"0" * 16)


async def test_a_slow_resolver_gives_up_quickly(monkeypatch):
    monkeypatch.setattr(detection, "RESOLVE_TIMEOUT", 0.05)

    async def resolver(name: str) -> str:
        await asyncio.sleep(5)
        return "192.0.2.30"

    net = Network({})
    with pytest.raises(DetectError) as error:
        await detection.detect("slow.lan", resolver=resolver, **net.options())
    assert error.value.status == 422
