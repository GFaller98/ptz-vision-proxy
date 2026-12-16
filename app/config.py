from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Process settings. Per-camera settings live in the database."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "sqlite:////data/ptzvision.db"
    references_dir: Path = Path("/references")
    log_dir: Path = Path("/logs")
    master_encryption_key: str = Field(min_length=32)
    admin_username: str = "admin"
    admin_password: str = Field(min_length=12)
    admin_session_secret: str = Field(min_length=24)
    log_level: str = "INFO"
    enable_simulation: bool = False
    # Built front-end (index.html + assets/). None: app/web (the image), then frontend/dist (a source checkout).
    web_dist_dir: Path | None = None
    # Camera detection probes private addresses only unless this is set.
    detect_allow_public: bool = False


@lru_cache
def get_settings() -> Settings:
    return Settings()
