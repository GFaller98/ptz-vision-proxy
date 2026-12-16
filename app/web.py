"""Serves the built React front-end (frontend/dist) from the API's own origin.

/assets/* carry a content hash in their names, so they are cached for a year. Every other path that is not
an API route or a real file returns index.html, uncached, and the client-side router takes over.
"""

from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response

from app.config import get_settings

APP_WEB = Path(__file__).parent / "web"  # where the Docker image puts the build
REPO_DIST = Path(__file__).parents[1] / "frontend" / "dist"  # a source checkout after `pnpm build`

IMMUTABLE = "public, max-age=31536000, immutable"
CSP = ("default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; "
       "connect-src 'self'; "
       "frame-ancestors 'none'; base-uri 'self'")
NOT_BUILT = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>PTZ Vision Proxy</title></head>
<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;line-height:1.5">
<h1>Front-end not built</h1>
<p>Run <code>pnpm --dir frontend build</code>, or use the Vite dev server on :5173.</p>
<p>The API is up: <a href="/api/health">/api/health</a>.</p></body></html>"""


def find_dist() -> Path | None:
    """The folder holding index.html, looked up on each request so a rebuild needs no restart."""
    configured = get_settings().web_dist_dir
    candidates = [configured] if configured else [APP_WEB, REPO_DIST]
    for candidate in candidates:
        if (candidate / "index.html").is_file():
            return candidate.resolve()
    return None


def _index(dist: Path) -> FileResponse:
    return FileResponse(dist / "index.html", media_type="text/html",
                        headers={"Cache-Control": "no-cache", "Content-Security-Policy": CSP})


def mount_spa(app: FastAPI) -> None:
    """Register the catch-all. Call it after every other route and mount."""

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def spa(path: str, request: Request) -> Response:
        if path == "api" or path.startswith("api/"):
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        dist = find_dist()
        if dist is None:
            return HTMLResponse(NOT_BUILT, status_code=503, headers={"Cache-Control": "no-store"})
        if path in ("", "index.html"):
            return _index(dist)
        target = (dist / path).resolve()
        if not target.is_relative_to(dist):
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        if target.is_file():
            immutable = target.is_relative_to(dist / "assets")
            return FileResponse(target, headers={"Cache-Control": IMMUTABLE if immutable else "no-cache"})
        if path.startswith("assets/") or "." in path.rsplit("/", 1)[-1]:
            # A missing file (old hashed bundle, typo) must not come back as HTML with a 200.
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        return _index(dist)
