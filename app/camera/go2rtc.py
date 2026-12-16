"""Live video from go2rtc, relayed to the browser.

A camera whose snapshot URL is go2rtc's frame endpoint (http://go2rtc:1984/api/frame.jpeg?src=kitchen_sub)
can also stream live video: go2rtc's /api/ws?src=... sends the camera's H.264 as fragmented MP4 for Media
Source Extensions, without transcoding. The browser cannot reach go2rtc by its Docker name and go2rtc has
no login, so the app relays the WebSocket behind its own session (see routes.live_video). Nothing is decoded
here: bytes go through as they are.
"""

from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

FRAME_PATH = "/api/frame.jpeg"
WS_PATH = "/api/ws"


def live_source(snapshot_url: str) -> str | None:
    """go2rtc's WebSocket URL for a go2rtc frame.jpeg snapshot URL, or None when it is something else."""
    if not snapshot_url:
        return None
    parts = urlsplit(snapshot_url)
    if parts.scheme not in ("http", "https") or not parts.netloc or parts.path.rstrip("/") != FRAME_PATH:
        return None
    sources = parse_qs(parts.query).get("src") or []
    if len(sources) != 1 or not sources[0].strip():
        return None
    scheme = "wss" if parts.scheme == "https" else "ws"
    return urlunsplit((scheme, parts.netloc, WS_PATH, urlencode({"src": sources[0]}), ""))
