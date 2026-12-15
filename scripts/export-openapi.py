"""Write the API's OpenAPI schema to frontend/openapi.json.

The front-end's TypeScript types are generated from that file (`pnpm --dir frontend gen:api`). The running app
does not serve the schema (openapi_url=None), so this script builds it offline:

    python scripts/export-openapi.py            # writes frontend/openapi.json
    python scripts/export-openapi.py --check    # exits 1 when the committed file is out of date
"""

import json
import os
import sys
import tempfile
from pathlib import Path

from cryptography.fernet import Fernet

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "frontend" / "openapi.json"

# Throwaway values for the settings, so no real database or key is touched. Nothing is stored or connected.
_tmp = Path(tempfile.mkdtemp(prefix="ptz-openapi-"))
for key, value in {
    "DATABASE_URL": f"sqlite:///{(_tmp / 'openapi.db').as_posix()}",
    "REFERENCES_DIR": str(_tmp / "references"),
    "LOG_DIR": str(_tmp / "logs"),
    "MASTER_ENCRYPTION_KEY": Fernet.generate_key().decode(),
    "ADMIN_PASSWORD": "openapi-export-only",
    "ADMIN_SESSION_SECRET": "openapi-export-session-secret",
}.items():
    os.environ[key] = value
sys.path.insert(0, str(ROOT))

from app.main import app  # noqa: E402


def render() -> str:
    return json.dumps(app.openapi(), indent=2, sort_keys=True, ensure_ascii=False) + "\n"


def main() -> int:
    text = render()
    if "--check" in sys.argv:
        if not TARGET.is_file() or TARGET.read_text(encoding="utf-8") != text:
            print(f"{TARGET.relative_to(ROOT)} is out of date; run python scripts/export-openapi.py", file=sys.stderr)
            return 1
        return 0
    TARGET.write_text(text, encoding="utf-8")
    print(f"wrote {TARGET.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
