from cryptography.fernet import Fernet
from backend.config import settings


def _fernet() -> Fernet | None:
    if not settings.FERNET_KEY:
        return None
    return Fernet(settings.FERNET_KEY.encode())


def encrypt_token(token: str) -> str:
    f = _fernet()
    if f is None:
        return token
    return f.encrypt(token.encode()).decode()


def decrypt_token(token: str) -> str:
    f = _fernet()
    if f is None:
        return token
    try:
        return f.decrypt(token.encode()).decode()
    except Exception:
        return token
