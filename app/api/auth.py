"""Sign-in for the web app: JSON routes for the React front-end plus the shared failed-login limiter.

The session cookie (Starlette SessionMiddleware, SameSite=lax) is the same for the JSON routes and the form
routes in app/main.py. The JSON login only accepts application/json, which, together with SameSite, keeps a
cross-site HTML form from posting to it.
"""

import hmac
import math
import time
from collections import deque

from fastapi import APIRouter, HTTPException, Request, Response

from app.api import schemas
from app.api import schemas_out as out
from app.config import get_settings

router = APIRouter(prefix="/api/auth")

SESSION_KEY = "admin"


class LoginLimiter:
    """At most `limit` failed logins per `window` seconds per client address, in memory.

    Behind a reverse proxy every client shares the proxy's address, so the limit is generous.
    """

    def __init__(self, limit: int = 10, window: float = 300.0) -> None:
        self.limit = limit
        self.window = window
        self._failures: dict[str, deque[float]] = {}

    def _recent(self, key: str, now: float) -> deque[float]:
        failures = self._failures.setdefault(key, deque())
        while failures and now - failures[0] > self.window:
            failures.popleft()
        if not failures:
            self._failures.pop(key, None)
        return failures

    def retry_after(self, key: str) -> int:
        """Seconds until the next attempt is allowed; 0 when it is allowed now."""
        now = time.monotonic()
        failures = self._recent(key, now)
        if len(failures) < self.limit:
            return 0
        return max(1, math.ceil(self.window - (now - failures[0])))

    def failed(self, key: str) -> None:
        now = time.monotonic()
        self._recent(key, now)
        self._failures.setdefault(key, deque()).append(now)

    def reset(self) -> None:
        self._failures.clear()


limiter = LoginLimiter()


def client_key(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def credentials_ok(username: str, password: str) -> bool:
    settings = get_settings()
    user_ok = hmac.compare_digest(username.encode(), settings.admin_username.encode())
    password_ok = hmac.compare_digest(password.encode(), settings.admin_password.encode())
    return user_ok and password_ok


def signed_in(request: Request) -> bool:
    return request.session.get(SESSION_KEY) == get_settings().admin_username


def sign_in(request: Request) -> None:
    request.session.clear()
    request.session[SESSION_KEY] = get_settings().admin_username


def too_many_attempts(retry_after: int) -> HTTPException:
    return HTTPException(429, "Too many attempts, wait a minute", headers={"Retry-After": str(retry_after)})


@router.get("/session", response_model=out.SessionOut)
async def session(request: Request) -> dict:
    """Never 401: the front-end asks this to decide whether to show the login page."""
    if signed_in(request):
        return {"signed_in": True, "username": get_settings().admin_username}
    return {"signed_in": False, "username": None}


@router.post("/login", status_code=204, response_class=Response,
             responses={401: {"description": "Wrong username or password"}, 429: {"description": "Too many attempts"}})
async def login(payload: schemas.LoginIn, request: Request) -> Response:
    if not request.headers.get("content-type", "").lower().startswith("application/json"):
        raise HTTPException(415, "Send the sign-in as JSON")
    key = client_key(request)
    if wait := limiter.retry_after(key):
        raise too_many_attempts(wait)
    if not credentials_ok(payload.username, payload.password):
        limiter.failed(key)
        raise HTTPException(401, "Wrong username or password")
    sign_in(request)
    return Response(status_code=204)


@router.post("/logout", status_code=204, response_class=Response)
async def logout(request: Request) -> Response:
    request.session.clear()
    return Response(status_code=204)
