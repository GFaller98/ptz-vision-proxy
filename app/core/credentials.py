import base64
import binascii
import logging

from cryptography.fernet import Fernet, InvalidToken

from app.config import get_settings

logger = logging.getLogger(__name__)

KEY_HELP = (
    "MASTER_ENCRYPTION_KEY in .env is not a valid key. It must be 44 characters produced by: "
    'python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())" '
    "(changing it means saved camera passwords must be entered again)."
)


def load_fernet_key(raw: str) -> bytes:
    """Return a canonical Fernet key, tolerating harmless formatting slips.

    Older versions of the cryptography library decoded the key leniently, so a key with a stray
    character (for example "KEY==abc…=" where the line had one '=' too many) used to work. Newer
    versions are strict. Decoding leniently here yields the very same 32 bytes as before, so data
    encrypted with the old setup stays readable.
    """
    key = raw.strip().strip("\"'").strip()
    try:
        Fernet(key.encode())
        return key.encode()
    except ValueError:
        pass
    try:
        decoded = base64.urlsafe_b64decode(key.encode())
    except (binascii.Error, ValueError):
        decoded = b""
    if len(decoded) != 32:
        raise RuntimeError(KEY_HELP)
    logger.warning("MASTER_ENCRYPTION_KEY has stray characters (for example an extra '='); it was accepted, "
                   "but please correct it in .env")
    return base64.urlsafe_b64encode(decoded)


class CredentialService:
    def __init__(self) -> None:
        self._fernet = Fernet(load_fernet_key(get_settings().master_encryption_key))

    def encrypt(self, value: str) -> str:
        return self._fernet.encrypt(value.encode()).decode()

    def decrypt(self, value: str | None) -> str:
        if not value:
            return ""
        try:
            return self._fernet.decrypt(value.encode()).decode()
        except InvalidToken as exc:
            raise RuntimeError("Cannot decrypt camera credentials; check MASTER_ENCRYPTION_KEY") from exc

    @staticmethod
    def redact_url(url: str) -> str:
        if "@" not in url or "://" not in url:
            return url
        scheme, rest = url.split("://", 1)
        return f"{scheme}://***@{rest.rsplit('@', 1)[1]}"
