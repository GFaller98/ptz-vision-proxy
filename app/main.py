import hmac
import json
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from starlette.middleware.sessions import SessionMiddleware

from app import __version__
from app.api.routes import router
from app.config import get_settings
from app.database import init_database
from app.runtime import jobs, proxies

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


app = FastAPI(title="PTZ Vision Proxy", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None)
app.add_middleware(SessionMiddleware, secret_key=settings.admin_session_secret, same_site="lax", max_age=14 * 24 * 3600)
app.mount("/static", StaticFiles(directory=Path(__file__).parent / "static"), name="static")
templates = Jinja2Templates(directory=Path(__file__).parent / "templates")
# APP_VERSION is the build id baked into the image by the deploy script ("dev" when run from source).
_build = os.environ.get("APP_VERSION", "dev")
templates.env.globals.update(app_version=__version__, build=_build,
                             asset_version=__version__ if _build == "dev" else _build)
app.include_router(router)


def _signed_in(request: Request) -> bool:
    return request.session.get("admin") == settings.admin_username


@app.get("/", response_class=HTMLResponse)
async def index(request: Request):
    if not _signed_in(request):
        return RedirectResponse("/login", status_code=303)
    return templates.TemplateResponse(request, "index.html", {})


@app.get("/login", response_class=HTMLResponse)
async def login_page(request: Request):
    return templates.TemplateResponse(request, "login.html", {})


@app.post("/login")
async def login(request: Request):
    form = await request.form()
    user_ok = hmac.compare_digest(str(form.get("username", "")), settings.admin_username)
    password_ok = hmac.compare_digest(str(form.get("password", "")), settings.admin_password)
    if not (user_ok and password_ok):
        return templates.TemplateResponse(request, "login.html", {"error": "Wrong username or password"}, status_code=401)
    request.session["admin"] = settings.admin_username
    return RedirectResponse("/", status_code=303)


@app.post("/logout")
async def logout(request: Request):
    request.session.clear()
    return RedirectResponse("/login", status_code=303)
