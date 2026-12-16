import httpx
import pytest

from app.api import auth
from app.main import app

PASSWORD = "correct-horse-battery"


@pytest.fixture(autouse=True)
def fresh_limiter():
    auth.limiter.reset()
    yield
    auth.limiter.reset()


def client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://ui.local")


async def test_json_login_session_and_logout():
    async with client() as c:
        assert (await c.get("/api/auth/session")).json() == {"signed_in": False, "username": None}
        assert (await c.get("/api/cameras")).status_code == 401

        response = await c.post("/api/auth/login", json={"username": "admin", "password": PASSWORD})
        assert response.status_code == 204
        assert (await c.get("/api/auth/session")).json() == {"signed_in": True, "username": "admin"}
        assert (await c.get("/api/cameras")).status_code == 200

        assert (await c.post("/api/auth/logout")).status_code == 204
        assert (await c.get("/api/auth/session")).json()["signed_in"] is False
        assert (await c.get("/api/cameras")).status_code == 401


async def test_wrong_password_is_401_with_a_readable_message():
    async with client() as c:
        response = await c.post("/api/auth/login", json={"username": "admin", "password": "nope-nope-nope"})
        assert response.status_code == 401
        assert response.json()["detail"] == "Wrong username or password"
        assert (await c.get("/api/auth/session")).json()["signed_in"] is False


async def test_json_login_refuses_form_posts():
    async with client() as c:
        response = await c.post("/api/auth/login", data={"username": "admin", "password": PASSWORD})
        assert response.status_code in (415, 422)
        assert (await c.get("/api/auth/session")).json()["signed_in"] is False


async def test_form_login_still_redirects():
    async with client() as c:
        wrong = await c.post("/login", data={"username": "admin", "password": "nope-nope-nope"})
        assert wrong.status_code == 303 and wrong.headers["location"] == "/login?error=1"
        right = await c.post("/login", data={"username": "admin", "password": PASSWORD})
        assert right.status_code == 303 and right.headers["location"] == "/"
        assert (await c.get("/api/auth/session")).json()["signed_in"] is True
        out = await c.post("/logout")
        assert out.status_code == 303 and out.headers["location"] == "/login"


async def test_limiter_blocks_after_ten_failures_on_both_routes():
    async with client() as c:
        for attempt in range(10):
            route = c.post("/api/auth/login", json={"username": "admin", "password": f"wrong-{attempt}"}) if attempt % 2 \
                else c.post("/login", data={"username": "admin", "password": f"wrong-{attempt}"})
            assert (await route).status_code in (401, 303)
        blocked = await c.post("/api/auth/login", json={"username": "admin", "password": PASSWORD})
        assert blocked.status_code == 429
        assert int(blocked.headers["retry-after"]) > 0
        assert blocked.json()["detail"] == "Too many attempts, wait a minute"
        form = await c.post("/login", data={"username": "admin", "password": PASSWORD})
        assert form.status_code == 429 and "retry-after" in form.headers
        assert (await c.get("/api/auth/session")).json()["signed_in"] is False


def test_limiter_forgets_old_failures(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(auth.time, "monotonic", lambda: now[0])
    limiter = auth.LoginLimiter(limit=2, window=60)
    limiter.failed("a")
    limiter.failed("a")
    assert limiter.retry_after("a") == 60
    assert limiter.retry_after("b") == 0
    now[0] += 61
    assert limiter.retry_after("a") == 0
