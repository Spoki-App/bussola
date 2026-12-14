import contextlib
import http.client
import json
import os
import re
import tempfile
import threading
import time
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from importlib import metadata
from pathlib import Path

from pydantic import BaseModel, ConfigDict, TypeAdapter, field_validator

from bussola.ai.base import AiError
from bussola.ai.config import load_user_config
from bussola.config import APP_NAME

PYPI_URL = f"https://pypi.org/pypi/{APP_NAME}/json"
RELEASE_URL = "https://github.com/Spoki-App/bussola/releases/tag/v{version}"
RELEASES_API_URL = "https://api.github.com/repos/Spoki-App/bussola/releases?per_page=30"
CACHE_FILE = "update-check.json"
CHECK_ENV = "BUSSOLA_UPDATE_CHECK"
OFF_VALUES = frozenset({"0", "false", "no", "off"})
REQUEST_TIMEOUT_SECONDS = 3.0
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
CHECK_INTERVAL_SECONDS = 24 * 60 * 60
RETRY_INTERVAL_SECONDS = 60 * 60
WAKE_INTERVAL_SECONDS = 60 * 60
PRE_RELEASE_PHASES = {"a": 0, "b": 1, "rc": 2}
FINAL_PHASE = len(PRE_RELEASE_PHASES)
DEV_ONLY_PHASE = -1
VERSION_PATTERN = re.compile(
    r"v?(?P<release>\d+(?:\.\d+)*)(?:(?P<phase>a|b|rc)(?P<pre>\d+))?(?:\.post(?P<post>\d+))?(?:\.dev(?P<dev>\d+))?(?:\+[0-9a-z.]+)?",
    re.IGNORECASE,
)


class UpdateCheckError(Exception):
    pass


@dataclass(frozen=True, order=True)
class Version:
    release: tuple[int, ...]
    pre: tuple[int, int]
    post: int
    dev: float

    @property
    def is_prerelease(self) -> bool:
        return self.pre[0] != FINAL_PHASE or self.dev != float("inf")


def parse_version(text: str) -> Version | None:
    match = VERSION_PATTERN.fullmatch(text.strip())
    if match is None:
        return None
    release = tuple(int(part) for part in match["release"].split("."))
    while len(release) > 1 and release[-1] == 0:
        release = release[:-1]
    phase = match["phase"]
    if phase is not None:
        pre = (PRE_RELEASE_PHASES[phase.lower()], int(match["pre"]))
    elif match["dev"] is not None and match["post"] is None:
        pre = (DEV_ONLY_PHASE, 0)
    else:
        pre = (FINAL_PHASE, 0)
    post = int(match["post"]) if match["post"] is not None else -1
    dev = float(match["dev"]) if match["dev"] is not None else float("inf")
    return Version(release, pre, post, dev)


def is_newer(latest: str | None, current: str | None) -> bool:
    latest_version = parse_version(latest) if latest else None
    current_version = parse_version(current) if current else None
    if latest_version is None or current_version is None or latest_version.is_prerelease:
        return False
    return latest_version > current_version


def installed_version() -> str | None:
    try:
        return metadata.version(APP_NAME)
    except metadata.PackageNotFoundError:
        return None


def update_check_enabled(config_file: Path | None) -> bool:
    if os.environ.get(CHECK_ENV, "").strip().lower() in OFF_VALUES:
        return False
    try:
        return load_user_config(config_file).updates.check
    except AiError:
        return False


def fetch_latest_version(timeout: float = REQUEST_TIMEOUT_SECONDS) -> str:
    request = urllib.request.Request(PYPI_URL, headers={"Accept": "application/json", "User-Agent": APP_NAME})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read(MAX_RESPONSE_BYTES + 1)
    except (OSError, http.client.HTTPException, ValueError) as error:
        raise UpdateCheckError(f"Could not reach PyPI: {error}") from error
    if len(body) > MAX_RESPONSE_BYTES:
        raise UpdateCheckError("The PyPI answer is too large")
    try:
        version = json.loads(body)["info"]["version"]
    except (ValueError, KeyError, TypeError) as error:
        raise UpdateCheckError("The PyPI answer has no version") from error
    if not isinstance(version, str) or parse_version(version) is None:
        raise UpdateCheckError("The PyPI answer has no valid version")
    return version


@dataclass(frozen=True)
class ReleaseNotes:
    version: str
    notes: str
    url: str


class _Release(BaseModel):
    model_config = ConfigDict(extra="ignore")

    tag_name: str
    body: str | None = None
    html_url: str
    draft: bool = False
    prerelease: bool = False


def fetch_release_notes(current: str | None, latest: str, timeout: float = REQUEST_TIMEOUT_SECONDS) -> list[ReleaseNotes]:
    request = urllib.request.Request(RELEASES_API_URL, headers={"Accept": "application/vnd.github+json", "User-Agent": APP_NAME})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read(MAX_RESPONSE_BYTES + 1)
    except (OSError, http.client.HTTPException, ValueError) as error:
        raise UpdateCheckError(f"Could not load the release notes: {error}") from error
    if len(body) > MAX_RESPONSE_BYTES:
        raise UpdateCheckError("The release notes are too large")
    try:
        releases = _RELEASES.validate_json(body)
    except ValueError as error:
        raise UpdateCheckError("The release notes could not be read") from error
    return _notes_between(releases, current, latest)


def _notes_between(releases: list[_Release], current: str | None, latest: str) -> list[ReleaseNotes]:
    upper = parse_version(latest)
    lower = parse_version(current) if current else None
    found: list[tuple[Version, ReleaseNotes]] = []
    for release in releases:
        version = parse_version(release.tag_name)
        if release.draft or release.prerelease or version is None or version.is_prerelease or upper is None or version > upper:
            continue
        if lower is not None and version <= lower:
            continue
        found.append((version, ReleaseNotes(version=release.tag_name.removeprefix("v"), notes=(release.body or "").strip(), url=release.html_url)))
    found.sort(key=lambda item: item[0], reverse=True)
    return [notes for _, notes in found]


_RELEASES = TypeAdapter(list[_Release])


class CheckResult(BaseModel):
    model_config = ConfigDict(frozen=True, strict=True, extra="forbid")

    checked_at: float
    latest_version: str | None
    succeeded: bool

    @field_validator("latest_version")
    @classmethod
    def _a_version(cls, version: str | None) -> str | None:
        if version is not None and parse_version(version) is None:
            raise ValueError("not a version")
        return version

    def is_fresh(self, now: float) -> bool:
        age = now - self.checked_at
        return 0 <= age < (CHECK_INTERVAL_SECONDS if self.succeeded else RETRY_INTERVAL_SECONDS)


def read_cache(path: Path) -> CheckResult | None:
    try:
        return CheckResult.model_validate_json(path.read_bytes())
    except (OSError, ValueError):
        return None


def write_cache(path: Path, result: CheckResult) -> None:
    with contextlib.suppress(OSError):
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, prefix=f".{path.name}.", delete=False) as handle:
            handle.write(result.model_dump_json())
        Path(handle.name).replace(path)


@dataclass(frozen=True)
class UpdateStatus:
    enabled: bool
    current_version: str | None
    latest_version: str | None = None
    update_available: bool = False
    release_url: str | None = None
    update_command: str | None = None
    checked_at: datetime | None = None


@dataclass(frozen=True)
class ReleaseSource:
    latest: Callable[[], str] = fetch_latest_version
    notes: Callable[[str | None, str], list[ReleaseNotes]] = fetch_release_notes


DEFAULT_SOURCE = ReleaseSource()


class UpdateChecker:
    def __init__(
        self,
        cache_file: Path,
        current_version: str | None,
        *,
        enabled: bool,
        command: str | None = None,
        source: ReleaseSource = DEFAULT_SOURCE,
    ) -> None:
        self.cache_file = cache_file
        self.current_version = current_version
        self.enabled = enabled and current_version is not None and parse_version(current_version) is not None
        self.command = command
        self._source = source
        self._notes: dict[str, list[ReleaseNotes]] = {}
        self._lock = threading.Lock()
        self._stopped = threading.Event()
        self._thread: threading.Thread | None = None
        self._result = read_cache(cache_file) if self.enabled else None

    def status(self) -> UpdateStatus:
        if not self.enabled:
            return UpdateStatus(enabled=False, current_version=self.current_version)
        with self._lock:
            result = self._result
        if result is None:
            return UpdateStatus(enabled=True, current_version=self.current_version)
        latest = result.latest_version
        available = is_newer(latest, self.current_version)
        return UpdateStatus(
            enabled=True,
            current_version=self.current_version,
            latest_version=latest,
            update_available=available,
            release_url=RELEASE_URL.format(version=latest) if available else None,
            update_command=self.command if available else None,
            checked_at=datetime.fromtimestamp(result.checked_at, UTC),
        )

    def release_notes(self) -> list[ReleaseNotes]:
        status = self.status()
        latest = status.latest_version
        if not status.update_available or latest is None:
            return []
        with self._lock:
            cached = self._notes.get(latest)
        if cached is not None:
            return cached
        notes = self._source.notes(self.current_version, latest)
        with self._lock:
            self._notes[latest] = notes
        return notes

    def check_if_due(self, now: float) -> None:
        if not self.enabled:
            return
        cached = read_cache(self.cache_file)
        with self._lock:
            if cached is not None:
                self._result = cached
            previous = self._result
        if previous is not None and previous.is_fresh(now):
            return
        try:
            result = CheckResult(checked_at=now, latest_version=self._source.latest(), succeeded=True)
        except UpdateCheckError:
            result = CheckResult(checked_at=now, latest_version=previous.latest_version if previous else None, succeeded=False)
        with self._lock:
            self._result = result
        write_cache(self.cache_file, result)

    def start(self) -> None:
        if not self.enabled or self._thread is not None:
            return
        self._stopped = threading.Event()
        self._thread = threading.Thread(target=self._run, args=(self._stopped,), name="bussola-update-check", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stopped.set()
        self._thread = None

    def _run(self, stopped: threading.Event) -> None:
        while not stopped.is_set():
            self.check_if_due(time.time())
            stopped.wait(WAKE_INTERVAL_SECONDS)
