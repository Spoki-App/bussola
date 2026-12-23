import threading
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path

FETCH_TURN_SECONDS = 60

_guard = threading.Lock()
_turns: dict[Path, threading.Lock] = {}


@contextmanager
def fetch_turn(root: Path) -> Generator[None]:
    with _guard:
        turn = _turns.setdefault(root, threading.Lock())
    taken = turn.acquire(timeout=FETCH_TURN_SECONDS)
    try:
        yield
    finally:
        if taken:
            turn.release()
