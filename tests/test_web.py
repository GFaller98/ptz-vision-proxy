from pathlib import Path

import httpx
import pytest

from app.config import get_settings
from app.main import app
from app.web import CSP


@pytest.fixture
def dist(tmp_path, monkeypatch) -> Path:
    root = tmp_path / "dist"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text('<!doctype html><div id="root"></div>', encoding="utf-8")
    (root / "assets" / "a.js").write_text("console.log(1)", encoding="utf-8")
    (root / "logo.svg").write_text("<svg/>", encoding="utf-8")
    monkeypatch.setattr(get_settings(), "web_dist_dir", root)
    return root


def client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local")


async def test_client_routes_get_index_html_uncached_with_csp(dist):
    async with client() as c:
        for path in ("/", "/cameras/x", "/presets/abc/", "/login"):
            response = await c.get(path)
            assert response.status_code == 200, path
            assert 'id="root"' in response.text
            assert response.headers["cache-control"] == "no-cache"
            assert response.headers["content-security-policy"] == CSP


async def test_assets_are_immutable_and_other_files_are_revalidated(dist):
    async with client() as c:
        asset = await c.get("/assets/a.js")
        assert asset.status_code == 200 and asset.text == "console.log(1)"
        assert asset.headers["cache-control"] == "public, max-age=31536000, immutable"
        logo = await c.get("/logo.svg")
        assert logo.status_code == 200 and logo.headers["cache-control"] == "no-cache"
        assert (await c.get("/assets/missing.js")).status_code == 404


async def test_unknown_api_paths_are_json_404(dist):
    async with client() as c:
        response = await c.get("/api/nope")
        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}


async def test_path_traversal_is_refused(dist):
    async with client() as c:
        for path in ("/..%2fapp/main.py", "/assets/..%2f..%2fapp/main.py", "/%2e%2e/%2e%2e/etc/passwd"):
            response = await c.get(path)
            assert "import" not in response.text and "root:" not in response.text, path
            assert response.status_code in (200, 404), path


async def test_openapi_schema_is_not_served(dist):
    async with client() as c:
        response = await c.get("/openapi.json")
        assert response.status_code == 404 or 'id="root"' in response.text
        assert "openapi" not in response.text


async def test_missing_build_gives_503_and_the_api_still_works(tmp_path, monkeypatch):
    monkeypatch.setattr(get_settings(), "web_dist_dir", tmp_path / "nothing-here")
    async with client() as c:
        page = await c.get("/")
        assert page.status_code == 503
        assert "pnpm --dir frontend build" in page.text
        assert (await c.get("/api/health")).json()["status"] == "ok"


async def test_catalog_routes_do_not_collide_with_camera_routes(dist):
    async with client() as c:
        await c.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        # Loopback is refused before any probe (422), so this proves the route is detection and needs no network.
        detect = await c.post("/api/cameras/detect", json={"host": "127.0.0.1"})
        assert detect.status_code == 422
        assert (await c.get("/api/catalog")).status_code == 200
        assert (await c.get("/api/cameras/detect")).status_code == 404  # GET still means "camera called detect"


async def test_legacy_ui_is_gone(dist):
    async with client() as c:
        await c.post("/login", data={"username": "admin", "password": "correct-horse-battery"})
        for path in ("/static/app.js", "/static/app.css"):
            assert (await c.get(path)).status_code == 404, path
        # /legacy is now just a client route: the SPA answers it.
        assert 'id="root"' in (await c.get("/legacy")).text
