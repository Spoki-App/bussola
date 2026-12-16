import os
import subprocess
import threading
from collections.abc import Callable, Mapping, Sequence

from bussola.forge.base import PullSignal

RETRY_SECONDS = 600.0
TIMED_OUT_EXIT_CODE = 8
EVENT_PREFIX = "{"
LISTENING_PREFIX = "Listening for events"
INTERRUPTED_MARKS = ("reconnecting", "retrying", "creating it again")
UNSUPPORTED_MARKS = ("not enabled for this account", "unknown command")


class EventListener:
    def __init__(
        self, command: Sequence[str], environment: Mapping[str, str], on_signal: Callable[[PullSignal], None], retry_seconds: float = RETRY_SECONDS
    ) -> None:
        self._command = list(command)
        self._environment = {**os.environ, **environment}
        self._on_signal = on_signal
        self._retry_seconds = retry_seconds
        self._guard = threading.Lock()
        self._stopped = threading.Event()
        self._process: subprocess.Popen[str] | None = None
        self._thread = threading.Thread(target=self._run, name="bussola-pull-request-events", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        with self._guard:
            self._stopped.set()
            if self._process is not None:
                self._process.terminate()

    def join(self, timeout: float) -> bool:
        self._thread.join(timeout)
        return not self._thread.is_alive()

    def _run(self) -> None:
        while (process := self._start()) is not None:
            supported = self._follow(process)
            exit_code = process.wait()
            if self._stopped.is_set():
                return
            self._on_signal(PullSignal.SILENT)
            if not supported:
                self._on_signal(PullSignal.UNSUPPORTED)
                return
            if exit_code != TIMED_OUT_EXIT_CODE:
                self._stopped.wait(self._retry_seconds)

    def _start(self) -> subprocess.Popen[str] | None:
        with self._guard:
            if self._stopped.is_set():
                return None
            try:
                self._process = subprocess.Popen(
                    self._command,
                    env=self._environment,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                )
            except OSError:
                self._process = None
        if self._process is None:
            self._on_signal(PullSignal.UNSUPPORTED)
        return self._process

    def _follow(self, process: subprocess.Popen[str]) -> bool:
        supported = True
        with process:
            for line in process.stdout or ():
                if any(mark in line for mark in UNSUPPORTED_MARKS) and not line.startswith(EVENT_PREFIX):
                    supported = False
                signal = _signal_of(line)
                if signal is not None and not self._stopped.is_set():
                    self._on_signal(signal)
        return supported


def _signal_of(line: str) -> PullSignal | None:
    if line.startswith(EVENT_PREFIX):
        return PullSignal.CHANGED
    if line.startswith(LISTENING_PREFIX):
        return PullSignal.LISTENING
    return PullSignal.SILENT if any(mark in line for mark in INTERRUPTED_MARKS) else None
