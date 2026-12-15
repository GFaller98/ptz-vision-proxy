import os
import tempfile
from pathlib import Path

# Test-only settings (throwaway key and password), set before the app reads them.
_TMP = Path(tempfile.mkdtemp(prefix="ptz-tests-"))
os.environ["DATABASE_URL"] = f"sqlite:///{(_TMP / 'test.db').as_posix()}"
os.environ["REFERENCES_DIR"] = str(_TMP / "references")
os.environ["LOG_DIR"] = str(_TMP / "logs")
os.environ["MASTER_ENCRYPTION_KEY"] = "w65yJzNL5zOZ8wqX6EGIl8lqFesKLlMs5I5H34gPlhM="
os.environ["ADMIN_USERNAME"] = "admin"
os.environ["ADMIN_PASSWORD"] = "correct-horse-battery"
os.environ["ADMIN_SESSION_SECRET"] = "test-session-secret-that-is-long-enough"
os.environ["ENABLE_SIMULATION"] = "true"

import pytest  # noqa: E402

from app import models  # noqa: E402,F401  (registers tables)
from app.database import Base, engine  # noqa: E402


@pytest.fixture(autouse=True)
def database():
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    yield
    Base.metadata.drop_all(engine)
