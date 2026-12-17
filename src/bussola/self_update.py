import contextlib
import errno
import os
import re
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
import tomllib
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from enum import StrEnum
from importlib import metadata, util
from pathlib import Path
from urllib.parse import unquote, urlsplit

from pydantic import BaseModel

from bussola.config import APP_NAME, AppSettings
from bussola.errors import ConflictError
from bussola.updates import CACHE_FILE, UpdateChecker, installed_version, is_newer

UV_RECEIPT = "uv-receipt.toml"
PIPX_METADATA = "pipx_metadata.json"
UV_COMMAND = f"uv tool upgrade {APP_NAME}"
UV_LATEST = f"{APP_NAME}@latest"
UV_REINSTALL_COMMAND = f"uv tool install {UV_LATEST}"
PIPX_COMMAND = f"pipx upgrade {APP_NAME}"
PIP_COMMAND = f"pip install --upgrade {APP_NAME}"
LOCK_FILE = "update.lock"
INSTALL_TIMEOUT_SECONDS = 600.0
VERSION_TIMEOUT_SECONDS = 30.0
KILL_GRACE_SECONDS = 5.0
OWN_PROCESS_GROUP = sys.platform != "win32"
NOT_SERVED = "bussola was not started with `bussola serve`, so restart it by hand"
MAX_OUTPUT_CHARACTERS = 64_000
RESTART_GRACE_SECONDS = 30.0
FILE_SCHEME = "file"
LOCKED_ERRNOS = frozenset({errno.EACCES, errno.EAGAIN})
VERSION_SCRIPT = f"import importlib.metadata as m; print(m.version({APP_NAME!r}))"
EXACT_VERSION_OPERATOR = "=="
VERSION_WILDCARD = "*"
NAME_SEPARATORS = re.compile(r"[-_.]+")


class InstallMethod(StrEnum):
    UV = "uv"
    PIPX = "pipx"
    PIP = "pip"
    CHECKOUT = "checkout"


@dataclass(frozen=True)
class Installation:
    method: InstallMethod
    command: str
    argv: tuple[str, ...] | None = None
    note: str | None = None

    @property
    def automatic(self) -> bool:
        return self.argv is not None


@dataclass(frozen=True)
class Environment:
    prefix: Path
    in_virtualenv: bool
    executable: str
    direct_url: str | None
    has_pip: bool

    @classmethod
    def current(cls) -> "Environment":
        return cls(Path(sys.prefix), sys.prefix != sys.base_prefix, sys.executable, _direct_url(), util.find_spec("pip") is not None)


def _direct_url() -> str | None:
    try:
        return metadata.distribution(APP_NAME).read_text("direct_url.json")
    except metadata.PackageNotFoundError:
        return None


@dataclass(frozen=True)
class Source:
    url: str
    folder: Path | None = None
    editable: bool = False


def detect_installation(environment: Environment, which: Callable[[str], str | None] = shutil.which) -> Installation:
    source = read_source(environment.direct_url)
    if source is not None and source.folder is not None:
        return _from_folder(source.folder, editable=source.editable, environment=environment)
    note = f"bussola was installed from {source.url}, so update it the way you installed it" if source else None
    receipt = environment.prefix / UV_RECEIPT
    if receipt.is_file():
        if _pins_exact_version(receipt):
            return _with_tool(Installation(InstallMethod.UV, UV_REINSTALL_COMMAND, note=note), which, "uv", "tool", "install", UV_LATEST)
        return _with_tool(Installation(InstallMethod.UV, UV_COMMAND, note=note), which, "uv", "tool", "upgrade", APP_NAME)
    if (environment.prefix / PIPX_METADATA).is_file():
        return _with_tool(Installation(InstallMethod.PIPX, PIPX_COMMAND, note=note), which, "pipx", "upgrade", APP_NAME)
    return _with_pip(Installation(InstallMethod.PIP, PIP_COMMAND, note=note), environment)


class UvRequirement(BaseModel):
    name: str
    specifier: str = ""


class UvTool(BaseModel):
    requirements: list[UvRequirement] = []


class UvReceipt(BaseModel):
    tool: UvTool


def _pins_exact_version(receipt: Path) -> bool:
    try:
        parsed = UvReceipt.model_validate(tomllib.loads(receipt.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        return False
    return any(_is_exact(requirement.specifier) for requirement in parsed.tool.requirements if _normalized(requirement.name) == APP_NAME)


def _is_exact(specifier: str) -> bool:
    clauses = (clause.strip() for clause in specifier.split(","))
    return any(clause.startswith(EXACT_VERSION_OPERATOR) and VERSION_WILDCARD not in clause for clause in clauses)


def _normalized(name: str) -> str:
    return NAME_SEPARATORS.sub("-", name).lower()


def _with_tool(installation: Installation, which: Callable[[str], str | None], name: str, *arguments: str) -> Installation:
    if installation.note is not None:
        return installation
    executable = which(name)
    if executable is None:
        return replace(installation, note=f"{name} is not on the PATH bussola runs with")
    return replace(installation, argv=(executable, *arguments))


def _with_pip(installation: Installation, environment: Environment) -> Installation:
    if installation.note is not None:
        return installation
    if not environment.in_virtualenv:
        return replace(installation, note="bussola is installed outside a virtual environment, so updating it could change packages other programs use")
    if not environment.has_pip:
        return replace(installation, note="pip is not installed in the environment bussola runs in")
    argv = (environment.executable, "-m", "pip", "install", "--upgrade", APP_NAME)
    return replace(installation, command=shlex.join(argv), argv=argv)


def read_source(direct_url: str | None) -> Source | None:
    if direct_url is None:
        return None
    try:
        payload = SourcePayload.model_validate_json(direct_url)
    except ValueError:
        return Source("an unknown source")
    parts = urlsplit(payload.url)
    if parts.scheme != FILE_SCHEME or payload.dir_info is None:
        return Source(payload.url)
    return Source(payload.url, Path(unquote(parts.path)), editable=payload.dir_info.editable)


class DirInfo(BaseModel):
    editable: bool = False


class SourcePayload(BaseModel):
    url: str
    dir_info: DirInfo | None = None


def _from_folder(folder: Path, *, editable: bool, environment: Environment) -> Installation:
    quoted = shlex.quote(str(folder))
    build = [f"npm --prefix {quoted}/frontend ci", f"npm --prefix {quoted}/frontend run build"]
    if editable:
        steps = [f"git -C {quoted} pull", f"uv sync --project {quoted}", *build]
    elif (environment.prefix / UV_RECEIPT).is_file():
        steps = [f"git -C {quoted} pull", *build, f"uv tool install --force {quoted}"]
    elif (environment.prefix / PIPX_METADATA).is_file():
        steps = [f"git -C {quoted} pull", *build, f"pipx install --force {quoted}"]
    else:
        steps = [f"git -C {quoted} pull", *build, f"pip install --upgrade {quoted}"]
    note = f"bussola runs from the folder {folder}, so it is updated from there"
    return Installation(InstallMethod.CHECKOUT, " && ".join(steps), note=note)


class UpdateCommandError(Exception):
    pass


type CommandRunner = Callable[[Sequence[str], Callable[[str], None]], int]
type VersionReader = Callable[[], str | None]


def run_command(argv: Sequence[str], on_output: Callable[[str], None], timeout: float = INSTALL_TIMEOUT_SECONDS) -> int:
    environment = {**os.environ, "NO_COLOR": "1", "PIP_NO_INPUT": "1"}
    deadline = time.monotonic() + timeout
    try:
        process = subprocess.Popen(
            list(argv),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=environment,
            start_new_session=OWN_PROCESS_GROUP,
        )
    except OSError as error:
        raise UpdateCommandError(f"Could not run {argv[0]}: {error}") from error
    reader = threading.Thread(target=_pump, args=(process, on_output), name="bussola-update-output", daemon=True)
    reader.start()
    try:
        code = process.wait(timeout=max(0.0, deadline - time.monotonic()))
        reader.join(max(0.0, deadline - time.monotonic()))
    except subprocess.TimeoutExpired:
        code = None
    if code is None or reader.is_alive():
        _kill_group(process)
        reader.join(KILL_GRACE_SECONDS)
        raise UpdateCommandError(f"The update took longer than {int(timeout)} seconds and was stopped")
    return code


def _pump(process: subprocess.Popen[str], on_output: Callable[[str], None]) -> None:
    if process.stdout is None:
        return
    with contextlib.suppress(OSError, ValueError):
        for line in process.stdout:
            on_output(line)


def _kill_group(process: subprocess.Popen[str]) -> None:
    with contextlib.suppress(OSError):
        if OWN_PROCESS_GROUP:
            os.killpg(process.pid, signal.SIGKILL)
        else:
            process.kill()
    with contextlib.suppress(subprocess.TimeoutExpired):
        process.wait(KILL_GRACE_SECONDS)


def version_reader(executable: str) -> VersionReader:
    def read() -> str | None:
        try:
            result = subprocess.run([executable, "-I", "-c", VERSION_SCRIPT], capture_output=True, text=True, timeout=VERSION_TIMEOUT_SECONDS, check=False)
        except (OSError, subprocess.SubprocessError):
            return None
        return result.stdout.strip() or None if result.returncode == 0 else None

    return read


class UpdateState(StrEnum):
    IDLE = "idle"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


@dataclass(frozen=True)
class UpdateJob:
    state: UpdateState = UpdateState.IDLE
    output: str = ""
    installed_version: str | None = None
    error: str | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None


class _InstallLock:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._descriptor: int | None = None

    def acquire(self) -> None:
        with contextlib.suppress(OSError):
            self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            descriptor = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        except OSError:
            return
        try:
            _lock_exclusively(descriptor)
        except OSError as error:
            os.close(descriptor)
            if error.errno in LOCKED_ERRNOS:
                raise ConflictError("Another bussola is installing an update") from error
            return
        self._descriptor = descriptor

    def release(self) -> None:
        if self._descriptor is not None:
            os.close(self._descriptor)
            self._descriptor = None


def _lock_exclusively(descriptor: int) -> None:
    if sys.platform != "win32":
        os.lockf(descriptor, os.F_TLOCK, 0)


class Updater:
    def __init__(
        self,
        installation: Installation,
        current_version: str | None,
        lock_file: Path,
        *,
        run: CommandRunner = run_command,
        read_version: VersionReader = lambda: None,
    ) -> None:
        self.installation = installation
        self.current_version = current_version
        self._install_lock = _InstallLock(lock_file)
        self._run_command = run
        self._read_version = read_version
        self._lock = threading.Lock()
        self._job = UpdateJob()

    def job(self) -> UpdateJob:
        with self._lock:
            return self._job

    def start(self) -> UpdateJob:
        argv = self.installation.argv
        if argv is None:
            raise ConflictError(f"bussola cannot update itself here: {self.installation.note}. Run {self.installation.command}")
        with self._lock:
            if self._job.state == UpdateState.RUNNING:
                raise ConflictError("An update is already running")
            if self._job.state == UpdateState.SUCCEEDED:
                raise ConflictError("The update is installed: restart bussola to run it")
            self._install_lock.acquire()
            self._job = UpdateJob(UpdateState.RUNNING, started_at=datetime.now(UTC))
            job = self._job
        threading.Thread(target=self._install, args=(argv,), name="bussola-update", daemon=True).start()
        return job

    def _install(self, argv: tuple[str, ...]) -> None:
        try:
            code = self._run_command(argv, self._append)
        except UpdateCommandError as error:
            self._finish(error=str(error))
            return
        except Exception as error:
            self._finish(error=f"The update stopped: {error}")
            raise
        finally:
            self._install_lock.release()
        if code != 0:
            self._finish(error=f"The update command failed with exit code {code}")
            return
        version = self._read_version()
        if version is None:
            self._finish(error="The update finished, but the installed version could not be read")
        elif not is_newer(version, self.current_version):
            self._finish(error=f"The update finished, but bussola {version} is still the installed version")
        else:
            self._finish(version=version)

    def _append(self, text: str) -> None:
        with self._lock:
            self._job = replace(self._job, output=(self._job.output + text)[-MAX_OUTPUT_CHARACTERS:])

    def _finish(self, *, error: str | None = None, version: str | None = None) -> None:
        state = UpdateState.FAILED if error is not None else UpdateState.SUCCEEDED
        with self._lock:
            self._job = replace(self._job, state=state, error=error, installed_version=version, finished_at=datetime.now(UTC))


class Restarter:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stop: Callable[[], None] | None = None
        self._requested = False

    def bind(self, stop: Callable[[], None]) -> None:
        with self._lock:
            self._stop = stop

    @property
    def available(self) -> bool:
        with self._lock:
            return self._stop is not None

    @property
    def requested(self) -> bool:
        with self._lock:
            return self._requested

    def request(self) -> None:
        with self._lock:
            stop = self._stop
            if stop is None:
                raise ConflictError(NOT_SERVED)
            self._requested = True
        stop()


@dataclass(frozen=True)
class Updates:
    checker: UpdateChecker
    updater: Updater
    restarter: Restarter = field(default_factory=Restarter)

    @classmethod
    def for_settings(cls, settings: AppSettings) -> "Updates":
        environment = Environment.current()
        installation = detect_installation(environment)
        current = installed_version()
        checker = UpdateChecker(settings.data_dir / CACHE_FILE, current, enabled=settings.update_check, command=installation.command)
        updater = Updater(installation, current, settings.data_dir / LOCK_FILE, read_version=version_reader(environment.executable))
        return cls(checker, updater)
