import threading

_guard = threading.Lock()
_locks: dict[int, threading.Lock] = {}


def exchange_lock(review_id: int) -> threading.Lock:
    with _guard:
        return _locks.setdefault(review_id, threading.Lock())
