import json
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import PlainTextResponse, RedirectResponse
from starlette.middleware.sessions import SessionMiddleware

from app import __version__
from app.api import auth, catalog_routes
from app.api.routes import router
from app.config import get_settings
from app.database import init_database
from app.runtime import jobs, proxies
from app.web import mount_spa

settings = get_settings()


class JsonLogFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {"time": self.formatTime(record), "level": record.levelname.lower(), "logger": record.name,
                   "message": record.getMessage()}
        if hasattr(record, "event"):
            payload["event"] = record.event
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, default=str)


def _configure_logging() -> None:
    settings.log_dir.mkdir(parents=True, exist_ok=True)
    formatter = JsonLogFormatter()
    handlers = [logging.StreamHandler(), logging.FileHandler(settings.log_dir / "ptz-vision-proxy.jsonl")]
    for handler in handlers:
        handler.setFormatter(formatter)
    logging.basicConfig(level=settings.log_level, handlers=handlers, force=True)


@asynccontextmanager
async def lifespan(_: FastAPI):
    _configure_logging()
    settings.references_dir.mkdir(parents=True, exist_ok=True)
    init_database()
    await proxies.start_all()
    yield
    await jobs.shutdown()
    await proxies.shutdown()


# openapi_url=None: the schema is exported offline (scripts/export-openapi.py), not served.
app = FastAPI(title="PTZ Vision Proxy", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None,
              openapi_url=None)
app.add_middleware(SessionMiddleware, secret_key=settings.admin_session_secret, same_site="lax", max_age=14 * 24 * 3600)
app.include_router(auth.router)
app.include_router(catalog_routes.router)
app.include_router(router)

# -- form sign-in (compatibility: scripts and older bookmarks post here) ----------------------------
@app.post("/login", include_in_schema=False)
async def login(request: Request):
    key = auth.client_key(request)
    if wait := auth.limiter.retry_after(key):
        return PlainTextResponse("Too many attempts, wait a minute", status_code=429,
                                 headers={"Retry-After": str(wait)})
    form = await request.form()
    if not auth.credentials_ok(str(form.get("username", "")), str(form.get("password", ""))):
        auth.limiter.failed(key)
        return RedirectResponse("/login?error=1", status_code=303)
    auth.sign_in(request)
    return RedirectResponse("/", status_code=303)


@app.post("/logout", include_in_schema=False)
async def logout(request: Request):
    request.session.clear()
    return RedirectResponse("/login", status_code=303)


# Last: everything else is the React app.
mount_spa(app)
