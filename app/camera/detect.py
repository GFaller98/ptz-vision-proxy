"""Find out which camera answers at an address, and pre-fill the add-camera form from the catalog.

Safety rules (the address comes from a browser form):

- The host is resolved once and only that IP is probed. Loopback, unspecified, multicast and reserved addresses
  are refused; public addresses too, unless DETECT_ALLOW_PUBLIC is set.
- A fixed list of ports: the catalog's ONVIF ports, 80, 8000, 8080 and the port the user typed. TCP 554 gets a
  connect check only. Never a range or subnet scan.
- One detection at a time, 8 s in total, short timeouts per request, answers capped at 64 KB and parsed without
  DTDs or entities.
- Credentials travel only in the request body. They never reach logs, events or the answer, and at most two
  authenticated attempts are made per port (Tapo locks the account after repeated failures).
- Serial numbers and MAC addresses are never read or returned.

    python -m app.camera.detect 192.0.2.10 --user admin    prints the answer, a catalog fingerprint and a
                                                            sanitized fixture for tests/fixtures/onvif/
"""

import argparse
import asyncio
import datetime as dt
import getpass
import ipaddress
import json
import logging
import os
import re
import socket
import sys
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Literal
from urllib.parse import urlsplit, urlunsplit

import httpx

from app.camera import catalog as cat
from app.camera.onvif import probe_soap as soap

logger = logging.getLogger(__name__)

BUDGET_SECONDS = 8.0
CONNECT_TIMEOUT = 1.0
READ_TIMEOUT = 2.5
RESOLVE_TIMEOUT = 2.0
COMMON_ONVIF_PORTS = (80, 8000, 8080)
RTSP_PORT = 554
DEVICE_SERVICE_PATH = "/onvif/device_service"
MAX_AUTH_ATTEMPTS = 2
MAX_STREAM_PROFILES = 2

ProbeResult = Literal["onvif", "auth_required", "open", "closed", "timeout", "not_onvif"]
AuthKind = Literal["ignored", "ws_security", "digest"]
# The only reasons a probe can fail with. Nothing the camera sends ends up in a message.
Problem = Literal["no answer", "refused", "not ONVIF", "credentials rejected", "timeout"]

TcpCheck = Callable[[str, int, float], Awaitable[bool]]
Resolver = Callable[[str], Awaitable[str]]


class DetectError(Exception):
    """A request the API answers with an error status instead of a result."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


@dataclass
class Probe:
    port: int
    result: ProbeResult = "timeout"
    auth: AuthKind | None = None
    ms: int | None = None
    problem: Problem | None = None
    digest_challenge: bool = False
    device: dict[str, str] | None = None
    raw_device: bytes | None = None  # kept for the CLI's fixture, never returned by the API

    def as_dict(self) -> dict:
        return {"port": self.port, "result": self.result, "auth": self.auth, "ms": self.ms}


@dataclass
class Run:
    host: str
    ip: str
    username: str = field(repr=False)
    password: str = field(repr=False)
    probes: dict[int, Probe] = field(default_factory=dict)
    rtsp: Probe | None = None
    clock_offset: dt.timedelta = dt.timedelta(0)
    best: Probe | None = None
    profiles: list[tuple[str, int | None, int | None]] = field(default_factory=list)
    stream_uris: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    elapsed_ms: int = 0

    @property
    def has_credentials(self) -> bool:
        return bool(self.username or self.password)


# -- address checks --------------------------------------------------------------------------------
async def _resolve(host: str) -> str:
    loop = asyncio.get_running_loop()
    infos = await loop.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return str(infos[0][4][0])


def check_address(ip: str, allow_public: bool) -> None:
    address = ipaddress.ip_address(ip)
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    if (address.is_loopback or address.is_unspecified or address.is_multicast or address.is_reserved
            or address == ipaddress.IPv4Address("255.255.255.255")):
        raise DetectError(422, "That address cannot be a camera (loopback, multicast or reserved)")
    if address.is_global and not allow_public:
        raise DetectError(403, "Detection only probes addresses on your local network. "
                               "Set DETECT_ALLOW_PUBLIC=true to allow public addresses.")


def _netloc(ip: str, port: int | None = None) -> str:
    host = f"[{ip}]" if ":" in ip else ip
    return f"{host}:{port}" if port else host


def strip_userinfo(uri: str, host: str | None = None) -> str | None:
    """The URI without user:password@, optionally pointed at another host (port kept). None if not RTSP."""
    try:
        parts = urlsplit(uri.strip())
        port = parts.port
    except ValueError:
        return None
    if parts.scheme.lower() not in ("rtsp", "rtsps") or not parts.hostname:
        return None
    return urlunsplit((parts.scheme.lower(), _netloc(host or parts.hostname, port), parts.path or "/",
                       parts.query, ""))


# -- HTTP ------------------------------------------------------------------------------------------
async def _post(client: httpx.AsyncClient, url: str, body: bytes,
                auth: httpx.Auth | None = None) -> tuple[int, httpx.Headers, bytes]:
    async with client.stream("POST", url, content=body, auth=auth) as response:
        chunks: list[bytes] = []
        size = 0
        async for chunk in response.aiter_bytes():
            size += len(chunk)
            if size > soap.MAX_RESPONSE_BYTES:
                raise soap.ProbeXmlError("answer too large")
            chunks.append(chunk)
        return response.status_code, response.headers, b"".join(chunks)


def _url(run: Run, port: int, path: str = DEVICE_SERVICE_PATH) -> str:
    return f"http://{_netloc(run.ip, port)}{path}"


def _digest_challenge(headers: httpx.Headers) -> bool:
    return any(v.lower().startswith("digest") for v in headers.get_list("www-authenticate"))


def _ws_header(run: Run) -> str:
    return soap.wsse_header(run.username, run.password, dt.datetime.now(dt.UTC) + run.clock_offset)


async def _probe_port(client: httpx.AsyncClient, run: Run, probe: Probe) -> None:
    """Stage A: GetDeviceInformation without credentials. Gwell answers it; most cameras ask for a password."""
    started = time.monotonic()
    try:
        status, headers, content = await _post(client, _url(run, probe.port), soap.get_device_information())
    except httpx.ConnectError:
        probe.result, probe.problem = "closed", "refused"
        return
    except httpx.TimeoutException:
        probe.result, probe.problem = "timeout", "timeout"
        return
    except (httpx.HTTPError, soap.ProbeXmlError):
        probe.result, probe.problem = "not_onvif", "not ONVIF"
        return
    finally:
        probe.ms = int((time.monotonic() - started) * 1000)
    _classify(probe, status, headers, content, auth="ignored")


def _classify(probe: Probe, status: int, headers: httpx.Headers, content: bytes, auth: AuthKind) -> None:
    if status == 401:
        probe.result, probe.digest_challenge = "auth_required", _digest_challenge(headers)
        probe.auth = "digest" if probe.digest_challenge else "ws_security"
        return
    try:
        root = soap.parse(content)
    except soap.ProbeXmlError:
        probe.result, probe.problem = "not_onvif", "not ONVIF"
        return
    if not soap.is_envelope(root):
        probe.result, probe.problem = "not_onvif", "not ONVIF"
        return
    device = soap.device_information(root)
    if device is not None:
        probe.result, probe.auth, probe.device, probe.raw_device, probe.problem = "onvif", auth, device, content, None
    elif soap.is_not_authorized(root):
        probe.result = "auth_required"
        probe.auth = "ws_security"
    else:
        probe.result = "onvif"  # an ONVIF server that would not tell who it is


async def _clock_offset(client: httpx.AsyncClient, run: Run, port: int) -> None:
    try:
        _, _, content = await _post(client, _url(run, port), soap.get_system_date_and_time())
        camera_now = soap.system_clock(soap.parse(content))
    except (httpx.HTTPError, soap.ProbeXmlError):
        return
    if camera_now is not None:
        run.clock_offset = camera_now - dt.datetime.now(dt.UTC)


async def _authenticate(client: httpx.AsyncClient, run: Run, probe: Probe) -> None:
    """Stage B: GetDeviceInformation with the camera account. Two attempts at most."""
    if probe.auth != "digest":
        await _clock_offset(client, run, probe.port)
    attempts = 0
    use_digest = probe.auth == "digest"
    while attempts < MAX_AUTH_ATTEMPTS:
        attempts += 1
        auth = httpx.DigestAuth(run.username, run.password) if use_digest else None
        header = "" if use_digest else _ws_header(run)
        try:
            status, headers, content = await _post(client, _url(run, probe.port),
                                                   soap.envelope("<tds:GetDeviceInformation/>", header), auth)
        except httpx.TimeoutException:
            probe.problem = "timeout"
            return
        except (httpx.HTTPError, soap.ProbeXmlError):
            probe.problem = "no answer"
            return
        before = probe.result
        _classify(probe, status, headers, content, auth="digest" if use_digest else "ws_security")
        if probe.result == "onvif":
            return
        probe.result = before
        if status == 401 and _digest_challenge(headers) and not use_digest:
            use_digest = True  # WS-Security refused at the HTTP level: one retry with HTTP Digest
            continue
        break
    probe.problem = "credentials rejected"


async def _describe_streams(client: httpx.AsyncClient, run: Run, probe: Probe) -> None:
    """Stage C, best port only: profiles, resolutions and RTSP paths."""
    def auth() -> tuple[str, httpx.Auth | None]:
        if probe.auth == "ws_security":
            return _ws_header(run), None
        if probe.auth == "digest":
            return "", httpx.DigestAuth(run.username, run.password)
        return "", None

    path = DEVICE_SERVICE_PATH
    try:
        header, http_auth = auth()
        _, _, content = await _post(client, _url(run, probe.port), soap.get_capabilities(header), http_auth)
        xaddr = soap.media_xaddr(soap.parse(content))
        if xaddr:
            path = urlsplit(xaddr).path or DEVICE_SERVICE_PATH  # the camera's own host in XAddr is ignored
    except (httpx.HTTPError, soap.ProbeXmlError, ValueError):
        pass
    try:
        header, http_auth = auth()
        _, _, content = await _post(client, _url(run, probe.port, path), soap.get_profiles(header), http_auth)
        run.profiles = soap.profiles(soap.parse(content))
    except (httpx.HTTPError, soap.ProbeXmlError):
        return
    for token, _, _ in run.profiles[:MAX_STREAM_PROFILES]:
        try:
            header, http_auth = auth()
            _, _, content = await _post(client, _url(run, probe.port, path), soap.get_stream_uri(token, header),
                                        http_auth)
        except (httpx.HTTPError, soap.ProbeXmlError):
            continue
        try:
            uri = soap.stream_uri(soap.parse(content))
        except soap.ProbeXmlError:
            continue
        clean = strip_userinfo(uri, run.host) if uri else None
        if clean:
            run.stream_uris.append(clean)


async def _tcp_open(ip: str, port: int, timeout: float) -> bool:
    _, writer = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout)
    writer.close()
    try:
        await writer.wait_closed()
    except OSError:
        pass
    return True


async def _check_rtsp(run: Run, tcp_check: TcpCheck) -> None:
    assert run.rtsp is not None
    started = time.monotonic()
    try:
        await tcp_check(run.ip, RTSP_PORT, CONNECT_TIMEOUT)
        run.rtsp.result = "open"
    except TimeoutError:
        run.rtsp.result = "timeout"
    except OSError:
        run.rtsp.result = "closed"
    finally:
        run.rtsp.ms = int((time.monotonic() - started) * 1000)


async def _stages(client: httpx.AsyncClient, run: Run, tcp_check: TcpCheck) -> None:
    await asyncio.gather(*(_probe_port(client, run, p) for p in run.probes.values()), _check_rtsp(run, tcp_check))
    locked = [p for p in run.probes.values() if p.result == "auth_required"]
    if locked and run.has_credentials:
        await asyncio.gather(*(_authenticate(client, run, p) for p in locked))
    identified = [p for p in run.probes.values() if p.result == "onvif" and p.device]
    run.best = identified[0] if identified else None
    if run.best is not None:
        await _describe_streams(client, run, run.best)


# -- result ----------------------------------------------------------------------------------------
def _warnings(run: Run, timed_out: bool, budget: float) -> list[str]:
    warnings = []
    answered = [p for p in run.probes.values() if p.result in ("onvif", "auth_required")]
    if timed_out:
        warnings.append(f"Detection stopped after {budget:g} s (timeout). The result may be incomplete.")
    if not answered:
        warnings.append("No ONVIF answer on ports " + ", ".join(str(p) for p in run.probes)
                        + " (no answer). Check the address and that ONVIF is enabled on the camera.")
    for probe in run.probes.values():
        if probe.result != "auth_required":
            continue
        if probe.problem == "credentials rejected":
            warnings.append(f"Port {probe.port}: credentials rejected. Check the camera account.")
        elif not run.has_credentials:
            warnings.append(f"Port {probe.port} asks for the camera account. Enter it to identify the model.")
    return warnings


def _rtsp_url(host: str, port: int, path: str) -> str:
    return f"rtsp://{_netloc(host, port)}{path if path.startswith('/') else '/' + path}"


def _prefill(run: Run, candidate: cat.Candidate) -> dict:
    from app.camera.drivers import DRIVERS  # late: the drivers pull in the app settings

    model = candidate.model
    driver = DRIVERS.get(model.driver)
    streams: list[dict] = []
    source: Literal["camera", "catalog"] = "catalog"
    if run.stream_uris:
        ids = ("main", "sub")
        streams = [{"id": ids[i] if i < len(ids) else f"stream{i + 1}", "url": uri}
                   for i, uri in enumerate(run.stream_uris)]
        source = "camera"
    elif model.rtsp is not None:
        streams = [{"id": s.id, "url": _rtsp_url(run.host, model.rtsp.port, s.path)} for s in model.rtsp.streams]
    stream = None
    if streams and (model.rtsp is None or model.rtsp.direct_read):
        wanted = next((s.id for s in model.rtsp.streams if s.recommended), None) if model.rtsp else None
        chosen = next((s for s in streams if s["id"] == wanted), streams[0])
        stream = {"url": chosen["url"], "needs_credentials": True, "source": source}
    port = candidate.port
    if port is None and model.onvif is not None:
        port = model.onvif.ports[0]
    return {
        "adapter_type": model.driver,
        "onvif_host": run.host,
        "onvif_port": port,
        "stream": stream,
        "streams": streams,
        "settle_min_seconds": driver.capabilities.settle_min_seconds if driver else None,
    }


def result(run: Run, timed_out: bool = False, budget: float = BUDGET_SECONDS) -> dict:
    answered = [p.port for p in run.probes.values() if p.result in ("onvif", "auth_required")]
    device = run.best.device if run.best else None
    sizes = [(w, h) for _, w, h in run.profiles if w and h]
    candidates = cat.rank(device, answered, sizes)
    probes = [p.as_dict() for p in run.probes.values()]
    if run.rtsp is not None:
        probes.append(run.rtsp.as_dict())
    return {
        "host": run.host,
        "elapsed_ms": run.elapsed_ms,
        "probes": probes,
        "device": {k: device.get(k) for k in ("manufacturer", "model", "firmware", "hardware_id")} if device else None,
        "candidates": [
            {
                "catalog_id": c.model.id,
                "driver": c.model.driver,
                "label": c.model.label,
                "confidence": c.confidence,
                "score": c.score,
                "reasons": c.reasons,
                "distinguish": c.model.distinguish,
                "prefill": _prefill(run, c),
            }
            for c in candidates
        ],
        "warnings": _warnings(run, timed_out, budget),
    }


# -- entry points ----------------------------------------------------------------------------------
_running = asyncio.Lock()


async def probe(host: str, username: str = "", password: str = "", port: int | None = None, *,
                allow_public: bool = False, transport: httpx.AsyncBaseTransport | None = None,
                tcp_check: TcpCheck | None = None, resolver: Resolver | None = None,
                budget: float = BUDGET_SECONDS) -> tuple[Run, bool]:
    """Run the probes. Returns the run and whether the time budget ran out."""
    if _running.locked():
        raise DetectError(429, "A detection is already running")
    async with _running:
        host = host.strip()
        try:
            # A slow resolver must not hold the lock (and block every other detection) for long.
            async with asyncio.timeout(RESOLVE_TIMEOUT):
                ip = await (resolver or _resolve)(host)
            ipaddress.ip_address(ip)
        except (OSError, ValueError, IndexError, TimeoutError) as exc:
            raise DetectError(422, "Could not resolve that address") from exc
        check_address(ip, allow_public)
        run = Run(host=host, ip=ip, username=username, password=password)
        ports = [*cat.load_catalog().onvif_ports(), *COMMON_ONVIF_PORTS, *([port] if port else [])]
        run.probes = {p: Probe(p) for p in dict.fromkeys(ports) if p != RTSP_PORT}
        run.rtsp = Probe(RTSP_PORT)
        started = time.monotonic()
        timed_out = False
        timeout = httpx.Timeout(READ_TIMEOUT, connect=CONNECT_TIMEOUT)
        headers = {"Connection": "close", "Content-Type": "application/soap+xml; charset=utf-8"}
        async with httpx.AsyncClient(transport=transport, timeout=timeout, headers=headers, trust_env=False,
                                     follow_redirects=False) as client:
            try:
                async with asyncio.timeout(budget):
                    await _stages(client, run, tcp_check or _tcp_open)
            except TimeoutError:
                timed_out = True
        run.elapsed_ms = int((time.monotonic() - started) * 1000)
        logger.info("Detection at %s took %d ms: %s", ip, run.elapsed_ms,
                    ", ".join(f"{p.port} {p.result}" for p in run.probes.values()))
        return run, timed_out


async def detect(host: str, username: str = "", password: str = "", port: int | None = None, **options) -> dict:
    """The DetectOut answer for POST /api/cameras/detect. Raises DetectError for refused addresses."""
    run, timed_out = await probe(host, username, password, port, **options)
    return result(run, timed_out, options.get("budget", BUDGET_SECONDS))


# -- command line ----------------------------------------------------------------------------------
_MAC = re.compile(rb"\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5}\b")
_IPV4 = re.compile(rb"\b(?:\d{1,3}\.){3}\d{1,3}\b")
_SERIAL = re.compile(rb"(<(?:[A-Za-z0-9_]+:)?SerialNumber>)[^<]*(</)")


def sanitize_fixture(xml: bytes) -> bytes:
    """A GetDeviceInformation answer safe to commit: no serial, MAC or IP address."""
    xml = _SERIAL.sub(rb"\1\2", xml)
    xml = _MAC.sub(b"00:00:00:00:00:00", xml)
    return _IPV4.sub(b"192.0.2.10", xml)


def fingerprint_block(device: dict[str, str]) -> dict:
    keys = {"manufacturer": "manufacturer", "model": "model", "hardware_id": "hardware_id", "firmware": "firmware"}
    return {key: {"regex": "^" + re.escape(device[name]) + "$", "verified": True}
            for key, name in keys.items() if device.get(name)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.camera.detect", description=__doc__.split("\n\n")[0])
    parser.add_argument("host")
    parser.add_argument("--user", default="", help="camera account; the password is asked for")
    parser.add_argument("--port", type=int, default=None, help="an extra ONVIF port to try")
    parser.add_argument("--allow-public", action="store_true", help="allow a public address")
    args = parser.parse_args(argv)
    # The drivers import the app settings. The command line needs none of them, so placeholders do.
    for name, value in (("MASTER_ENCRYPTION_KEY", "x" * 44), ("ADMIN_PASSWORD", "x" * 12),
                        ("ADMIN_SESSION_SECRET", "x" * 24), ("DATABASE_URL", "sqlite://")):
        os.environ.setdefault(name, value)
    password = getpass.getpass("Camera password: ") if args.user else ""
    try:
        run, timed_out = asyncio.run(probe(args.host, args.user, password, args.port,
                                           allow_public=args.allow_public))
    except DetectError as exc:
        print(exc.message, file=sys.stderr)
        return 2
    print(json.dumps(result(run, timed_out), indent=2))
    if run.best and run.best.device:
        print("\nFingerprint for app/camera/catalog.json (set verified only for values you saw on the camera):")
        print(json.dumps(fingerprint_block(run.best.device), indent=2))
    if run.best and run.best.raw_device:
        print("\nSanitized fixture for tests/fixtures/onvif/<catalog-id>.device_info.xml (check it before committing):")
        print(sanitize_fixture(run.best.raw_device).decode("utf-8", "replace"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
