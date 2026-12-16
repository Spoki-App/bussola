import logging
import os
import re
import tempfile
from pathlib import Path

from bussola.access import new_token

TOKEN_FILE = "session-token"
STORED_TOKEN = re.compile(r"[A-Za-z0-9_-]{32,256}")

logger = logging.getLogger(__name__)


def session_token(data_dir: Path, renew: bool = False) -> str:
    path = data_dir / TOKEN_FILE
    stored = None if renew else _read_token(path)
    if stored is not None:
        return stored
    try:
        return _store_token(path, new_token(), replace=renew or path.exists())
    except OSError as error:
        logger.warning("The session token could not be saved, so a restart will sign the browser out: %s", error)
        return new_token()


def _read_token(path: Path) -> str | None:
    try:
        text = path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        return None
    return text if STORED_TOKEN.fullmatch(text) else None


def _store_token(path: Path, token: str, replace: bool) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(dir=path.parent, prefix=f".{TOKEN_FILE}-", suffix=".tmp")
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, "w", encoding="ascii") as file:
            file.write(token)
        if replace:
            temporary.replace(path)
            return token
        return _link_unless_present(temporary, path, token)
    finally:
        temporary.unlink(missing_ok=True)


def _link_unless_present(temporary: Path, path: Path, token: str) -> str:
    try:
        os.link(temporary, path)
    except FileExistsError:
        return _read_token(path) or _store_token(path, token, replace=True)
    except OSError:
        temporary.replace(path)
    return token
