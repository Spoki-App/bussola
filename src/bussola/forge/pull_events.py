import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial

from sqlalchemy.exc import SQLAlchemyError

from bussola.errors import DomainError
from bussola.forge.base import ForgeError, PullListener, PullSignal
from bussola.forge.pulls import ConversationSync

logger = logging.getLogger(__name__)

SYNC_ERRORS = (ForgeError, DomainError, SQLAlchemyError)


class ExchangeBusyError(Exception):
    pass


@dataclass(frozen=True)
class PullKey:
    repository: str
    number: int


@dataclass(frozen=True)
class Listening:
    review_id: int
    listening: bool


@dataclass(frozen=True)
class Synced:
    review_id: int
    result: ConversationSync


@dataclass(frozen=True)
class Missed:
    review_id: int


type Notice = Listening | Synced | Missed
type Listen = Callable[[str, int, Callable[[PullSignal], None]], PullListener]


@dataclass(frozen=True)
class Limits:
    listeners: int = 8
    followers: int = 3
    linger_seconds: float = 10.0
    settle_seconds: float = 2.0
    unsupported_seconds: float = 3600.0


@dataclass(frozen=True, eq=False)
class Follower:
    pulls: dict[int, PullKey]
    notify: Callable[[Notice | None], None]


@dataclass(eq=False)
class _Watch:
    listener: PullListener | None = None
    listening: bool = False
    unused_since: float | None = None


class PullEvents:
    def __init__(self, listen: Listen, sync: Callable[[int], ConversationSync], limits: Limits | None = None) -> None:
        self._listen = listen
        self._sync = sync
        self._limits = limits or Limits()
        self._changed = threading.Condition(threading.RLock())
        self._followers: list[Follower] = []
        self._watches: dict[PullKey, _Watch] = {}
        self._pending: dict[int, float] = {}
        self._unsupported_until = 0.0
        self._worker: threading.Thread | None = None
        self._closed = False

    def has_room(self) -> bool:
        with self._changed:
            return not self._closed and len(self._followers) < self._limits.followers

    def follow(self, follower: Follower) -> None:
        with self._changed:
            if self._closed:
                follower.notify(None)
                return
            self._followers.append(follower)
            for review_id, key in follower.pulls.items():
                watch = self._watches.get(key)
                if watch is not None and watch.listening:
                    follower.notify(Listening(review_id, True))
            self._update_watches()
            if self._worker is None:
                self._worker = threading.Thread(target=self._run, name="bussola-pull-request-sync", daemon=True)
                self._worker.start()

    def unfollow(self, follower: Follower) -> None:
        with self._changed:
            if follower in self._followers:
                self._followers.remove(follower)
                self._update_watches()

    def close(self) -> None:
        with self._changed:
            self._closed = True
            for watch in self._watches.values():
                _stop(watch)
            self._watches.clear()
            self._pending.clear()
            for follower in self._followers:
                follower.notify(None)
            self._followers.clear()
            self._changed.notify_all()

    def _update_watches(self) -> None:
        now = time.monotonic()
        wanted = dict.fromkeys(key for follower in self._followers for key in follower.pulls.values())
        for key, watch in self._watches.items():
            if key in wanted:
                watch.unused_since = None
            elif watch.unused_since is None:
                watch.unused_since = now
        if now >= self._unsupported_until:
            for key in wanted:
                if key not in self._watches and self._make_room():
                    self._start(key)
        self._changed.notify_all()

    def _make_room(self) -> bool:
        if len(self._watches) < self._limits.listeners:
            return True
        unused = next((key for key, watch in self._watches.items() if watch.unused_since is not None), None)
        if unused is None:
            return False
        _stop(self._watches.pop(unused))
        return True

    def _start(self, key: PullKey) -> None:
        watch = _Watch()
        self._watches[key] = watch
        watch.listener = self._listen(key.repository, key.number, partial(self._on_signal, key, watch))

    def _on_signal(self, key: PullKey, watch: _Watch, signal: PullSignal) -> None:
        with self._changed:
            if self._watches.get(key) is not watch:
                return
            if signal == PullSignal.UNSUPPORTED:
                del self._watches[key]
                self._unsupported_until = time.monotonic() + self._limits.unsupported_seconds
                return
            if signal != PullSignal.CHANGED:
                self._set_listening(key, watch, signal == PullSignal.LISTENING)
            if signal != PullSignal.SILENT:
                due = time.monotonic() + self._limits.settle_seconds
                for review_id in self._reviews_of(key):
                    self._pending.setdefault(review_id, due)
                self._changed.notify_all()

    def _set_listening(self, key: PullKey, watch: _Watch, listening: bool) -> None:
        if watch.listening == listening:
            return
        watch.listening = listening
        for review_id in self._reviews_of(key):
            self._notify(Listening(review_id, listening))

    def _reviews_of(self, key: PullKey) -> set[int]:
        return {review_id for follower in self._followers for review_id, followed in follower.pulls.items() if followed == key}

    def _notify(self, notice: Notice) -> None:
        for follower in self._followers:
            if notice.review_id in follower.pulls:
                follower.notify(notice)

    def _run(self) -> None:
        while (review_id := self._next_review()) is not None:
            notice = self._synced(review_id)
            with self._changed:
                if notice is None:
                    self._pending.setdefault(review_id, time.monotonic() + self._limits.settle_seconds)
                else:
                    self._notify(notice)

    def _synced(self, review_id: int) -> Notice | None:
        try:
            return Synced(review_id, self._sync(review_id))
        except ExchangeBusyError:
            return None
        except SYNC_ERRORS as error:
            logger.warning("Could not sync review %s after a change on GitHub: %s", review_id, error)
            return Missed(review_id)

    def _next_review(self) -> int | None:
        with self._changed:
            while not self._closed:
                now = time.monotonic()
                self._stop_unused(now)
                followed = {review_id for follower in self._followers for review_id in follower.pulls}
                self._pending = {review_id: due for review_id, due in self._pending.items() if review_id in followed}
                ready = next((review_id for review_id, due in self._pending.items() if due <= now), None)
                if ready is not None:
                    del self._pending[ready]
                    return ready
                self._changed.wait(self._delay(now))
            return None

    def _stop_unused(self, now: float) -> None:
        expired = [key for key, watch in self._watches.items() if watch.unused_since is not None and watch.unused_since + self._limits.linger_seconds <= now]
        for key in expired:
            _stop(self._watches.pop(key))

    def _delay(self, now: float) -> float | None:
        expiries = [watch.unused_since + self._limits.linger_seconds for watch in self._watches.values() if watch.unused_since is not None]
        return max(min([*self._pending.values(), *expiries]) - now, 0.0) if self._pending or expiries else None


def _stop(watch: _Watch) -> None:
    if watch.listener is not None:
        watch.listener.stop()
