import pytest
from cryptography.fernet import Fernet

from app.core.credentials import load_fernet_key


def test_valid_key_is_used_as_is():
    key = Fernet.generate_key()
    assert load_fernet_key(key.decode()) == key


@pytest.mark.parametrize("mangle", [lambda k: "=" + k, lambda k: f'"{k}"', lambda k: f"  {k}\r"])
def test_formatting_slips_give_the_same_key(mangle):
    key = Fernet.generate_key()
    token = Fernet(key).encrypt(b"secret")
    fixed = load_fernet_key(mangle(key.decode()))
    assert Fernet(fixed).decrypt(token) == b"secret"


@pytest.mark.parametrize("bad", ["replace-with-a-fernet-key-xxxxxxxxxxxxxxxxxxxx", "short"])
def test_unusable_key_gives_a_clear_message(bad):
    with pytest.raises(RuntimeError, match="MASTER_ENCRYPTION_KEY"):
        load_fernet_key(bad)
