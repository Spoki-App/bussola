import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from collections.abc import Callable, Sequence
from pathlib import Path

import pytest
import uvicorn
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from bussola.app import create_app
from bussola.cli import app as cli_app
from bussola.config import AppSettings
from bussola.errors import ConflictError
from bussola.handler import serving
from bussola.handler.server import ServerAddress
from bussola.self_update import (
    LOCK_FILE,
    MAX_OUTPUT_CHARACTERS,
    PIP_COMMAND,
    PIPX_COMMAND,
    RESTART_GRACE_SECONDS,
    UV_COMMAND,
    UV_REINSTALL_COMMAND,
    Environment,
    Installation,
    InstallMethod,
    Restarter,
    UpdateCommandError,
    Updater,
    Updates,
    UpdateState,
    detect_installation,
    run_command,
    version_reader,
)
from bussola.updates import CACHE_FILE, UpdateChecker, installed_version
from tests.gitrepo import GitFixture

UV = Installation(InstallMethod.UV, UV_COMMAND, ("/bin/uv", "tool", "upgrade", "bussola"))
NOW = 1_800_000_000.0


def environment(prefix: Path, *, direct_url: object = None, in_virtualenv: bool = True, has_pip: bool = True) -> Environment:
    url = None if direct_url is None else json.dumps(direct_url)
    return Environment(prefix, in_virtualenv, "/venv/bin/python", url, has_pip)


def on_path(*names: str) -> Callable[[str], str | None]:
    return lambda name: f"/usr/local/bin/{name}" if name in names else None


TOOLS = [
    ("uv-receipt.toml", "uv", InstallMethod.UV, UV_COMMAND, ("/usr/local/bin/uv", "tool", "upgrade", "bussola")),
    ("pipx_metadata.json", "pipx", InstallMethod.PIPX, PIPX_COMMAND, ("/usr/local/bin/pipx", "upgrade", "bussola")),
]


@pytest.mark.parametrize("tool_install", TOOLS)
def test_a_tool_install_updates_with_its_own_tool(tmp_path: Path, tool_install: tuple[str, str, InstallMethod, str, tuple[str, ...]]) -> None:
    marker, tool, method, command, argv = tool_install
    (tmp_path / marker).write_text("")

    installation = detect_installation(environment(tmp_path), on_path(tool))
    missing = detect_installation(environment(tmp_path), on_path())

    assert (installation.method, installation.command, installation.argv, installation.automatic) == (method, command, argv, True)
    assert (missing.method, missing.command, missing.automatic) == (method, command, False)
    assert missing.note == f"{tool} is not on the PATH bussola runs with"


def uv_receipt(*requirements: str, python: str | None = None) -> str:
    lines = ["[tool]", f"requirements = [{', '.join(requirements)}]"]
    if python is not None:
        lines.append(f'python = "{python}"')
    lines.append('entrypoints = [{ name = "bussola", install-path = "/home/me/.local/bin/bussola", from = "bussola" }]')
    return "\n".join(lines) + "\n"


PINNED_RECEIPTS = [
    uv_receipt('{ name = "bussola", specifier = "==0.6.0" }'),
    uv_receipt('{ name = "bussola", specifier = "==0.6.0" }', '{ name = "rich" }', python="3.12"),
    uv_receipt('{ name = "Bussola", specifier = "===0.6.0" }'),
    uv_receipt('{ name = "bussola", specifier = ">=0.5, ==0.6.0" }'),
]

UNPINNED_RECEIPTS = [
    uv_receipt('{ name = "bussola" }'),
    uv_receipt('{ name = "bussola", specifier = ">=0.5,<0.7" }'),
    uv_receipt('{ name = "bussola", specifier = "~=0.6.0" }'),
    uv_receipt('{ name = "bussola", specifier = "==0.6.*" }'),
    uv_receipt('{ name = "bussola" }', '{ name = "rich", specifier = "==14.0.0" }'),
    "",
    "[tool\nrequirements = ",
    '[tool]\nrequirements = "bussola==0.6.0"\n',
]


@pytest.mark.parametrize("receipt", PINNED_RECEIPTS)
def test_a_uv_install_pinned_to_a_version_is_reinstalled_at_the_latest(tmp_path: Path, receipt: str) -> None:
    (tmp_path / "uv-receipt.toml").write_text(receipt)

    installation = detect_installation(environment(tmp_path), on_path("uv"))

    assert (installation.method, installation.command, installation.automatic) == (InstallMethod.UV, UV_REINSTALL_COMMAND, True)
    assert installation.argv == ("/usr/local/bin/uv", "tool", "install", "bussola@latest")


@pytest.mark.parametrize("receipt", UNPINNED_RECEIPTS)
def test_a_uv_install_not_pinned_to_a_version_is_upgraded(tmp_path: Path, receipt: str) -> None:
    (tmp_path / "uv-receipt.toml").write_text(receipt)

    installation = detect_installation(environment(tmp_path), on_path("uv"))

    assert (installation.command, installation.argv) == (UV_COMMAND, ("/usr/local/bin/uv", "tool", "upgrade", "bussola"))


def test_a_pinned_uv_install_without_uv_shows_the_reinstall_command(tmp_path: Path) -> None:
    (tmp_path / "uv-receipt.toml").write_text(PINNED_RECEIPTS[0])

    installation = detect_installation(environment(tmp_path), on_path())

    assert (installation.command, installation.automatic) == ("uv tool install bussola@latest", False)
    assert installation.note == "uv is not on the PATH bussola runs with"


def test_a_pinned_uv_install_from_a_link_is_not_updated_from_pypi(tmp_path: Path) -> None:
    (tmp_path / "uv-receipt.toml").write_text(PINNED_RECEIPTS[0])
    direct_url = {"url": "https://github.com/example/bussola.git", "vcs_info": {"vcs": "git", "commit_id": "abc"}}

    installation = detect_installation(environment(tmp_path, direct_url=direct_url), on_path("uv"))

    assert installation.automatic is False
    assert installation.note == "bussola was installed from https://github.com/example/bussola.git, so update it the way you installed it"


def test_a_virtualenv_with_pip_updates_with_that_pip(tmp_path: Path) -> None:
    installation = detect_installation(environment(tmp_path), on_path())

    assert installation.method == InstallMethod.PIP
    assert installation.argv == ("/venv/bin/python", "-m", "pip", "install", "--upgrade", "bussola")
    assert installation.command == "/venv/bin/python -m pip install --upgrade bussola"


@pytest.mark.parametrize(("in_virtualenv", "has_pip", "note"), [(False, True, "outside a virtual environment"), (True, False, "pip is not installed")])
def test_pip_is_not_run_where_it_is_not_safe(tmp_path: Path, in_virtualenv: bool, has_pip: bool, note: str) -> None:
    installation = detect_installation(environment(tmp_path, in_virtualenv=in_virtualenv, has_pip=has_pip), on_path())

    assert (installation.method, installation.command, installation.automatic) == (InstallMethod.PIP, PIP_COMMAND, False)
    assert installation.note is not None
    assert note in installation.note


def test_a_source_checkout_is_updated_by_hand_from_its_folder(tmp_path: Path) -> None:
    folder = tmp_path / "my clone"
    editable = {"url": folder.as_uri(), "dir_info": {"editable": True}}
    built: dict[str, object] = {"url": folder.as_uri(), "dir_info": {}}
    (tmp_path / "uv-receipt.toml").write_text("")

    development = detect_installation(environment(tmp_path, direct_url=editable), on_path("uv"))
    tool = detect_installation(environment(tmp_path, direct_url=built), on_path("uv"))

    quoted = f"'{folder}'"
    assert (development.method, development.automatic) == (InstallMethod.CHECKOUT, False)
    assert development.command.split(" && ") == [
        f"git -C {quoted} pull",
        f"uv sync --project {quoted}",
        f"npm --prefix {quoted}/frontend ci",
        f"npm --prefix {quoted}/frontend run build",
    ]
    assert tool.command.split(" && ")[-1] == f"uv tool install --force {quoted}"
    assert tool.note == f"bussola runs from the folder {folder}, so it is updated from there"


def test_a_tool_install_from_a_link_is_not_updated_from_pypi(tmp_path: Path) -> None:
    (tmp_path / "uv-receipt.toml").write_text("")
    direct_url = {"url": "https://github.com/example/bussola.git", "vcs_info": {"vcs": "git", "commit_id": "abc"}}

    installation = detect_installation(environment(tmp_path, direct_url=direct_url), on_path("uv"))

    assert (installation.method, installation.automatic) == (InstallMethod.UV, False)
    assert installation.note == "bussola was installed from https://github.com/example/bussola.git, so update it the way you installed it"


class FakeInstall:
    def __init__(self, *, code: int = 0, lines: Sequence[str] = ("Resolved 1 package\n", "Installed bussola 0.5.0\n")) -> None:
        self.code = code
        self.lines = lines
        self.calls: list[list[str]] = []
        self.release = threading.Event()
        self.release.set()
        self.error: UpdateCommandError | None = None

    def __call__(self, argv: Sequence[str], on_output: Callable[[str], None]) -> int:
        self.calls.append(list(argv))
        for line in self.lines:
            on_output(line)
        self.release.wait(5)
        if self.error is not None:
            raise self.error
        return self.code


def updater(tmp_path: Path, install: FakeInstall, version: str | None = "0.5.0", installation: Installation = UV) -> Updater:
    return Updater(installation, "0.4.0", tmp_path / LOCK_FILE, run=install, read_version=lambda: version)


def finished(running: Updater) -> UpdateState:
    deadline = time.monotonic() + 5
    while running.job().state == UpdateState.RUNNING and time.monotonic() < deadline:
        time.sleep(0.01)
    return running.job().state


def test_a_successful_update_reports_the_new_version_and_its_output(tmp_path: Path) -> None:
    install = FakeInstall()
    running = updater(tmp_path, install)

    started = running.start()

    assert started.state == UpdateState.RUNNING
    assert started.started_at is not None
    assert finished(running) == UpdateState.SUCCEEDED
    job = running.job()
    assert (job.installed_version, job.error) == ("0.5.0", None)
    assert job.output == "Resolved 1 package\nInstalled bussola 0.5.0\n"
    assert job.finished_at is not None
    assert install.calls == [["/bin/uv", "tool", "upgrade", "bussola"]]


def test_a_pinned_uv_install_runs_the_reinstall_and_checks_the_new_version(tmp_path: Path) -> None:
    (tmp_path / "uv-receipt.toml").write_text(PINNED_RECEIPTS[0])
    install = FakeInstall()
    running = updater(tmp_path, install, installation=detect_installation(environment(tmp_path), on_path("uv")))

    running.start()

    assert finished(running) == UpdateState.SUCCEEDED
    assert install.calls == [["/usr/local/bin/uv", "tool", "install", "bussola@latest"]]


@pytest.mark.parametrize(
    ("install", "version", "error"),
    [
        (FakeInstall(code=2, lines=("error: no network\n",)), "0.5.0", "The update command failed with exit code 2"),
        (FakeInstall(), "0.4.0", "The update finished, but bussola 0.4.0 is still the installed version"),
        (FakeInstall(), None, "The update finished, but the installed version could not be read"),
    ],
)
def test_a_failed_update_reports_why_and_keeps_its_output(tmp_path: Path, install: FakeInstall, version: str | None, error: str) -> None:
    running = updater(tmp_path, install, version)

    running.start()

    assert finished(running) == UpdateState.FAILED
    job = running.job()
    assert (job.error, job.installed_version) == (error, None)
    assert job.output == "".join(install.lines)


def test_a_command_that_cannot_run_is_a_failed_update(tmp_path: Path) -> None:
    install = FakeInstall(lines=())
    install.error = UpdateCommandError("Could not run uv: not found")
    running = updater(tmp_path, install)

    running.start()

    assert finished(running) == UpdateState.FAILED
    assert running.job().error == "Could not run uv: not found"


def ignore_thread_error(_args: threading.ExceptHookArgs) -> None:
    return None


def test_an_unexpected_failure_still_ends_the_update(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def broken(_argv: Sequence[str], _on_output: Callable[[str], None]) -> int:
        raise RuntimeError("unexpected")

    monkeypatch.setattr(threading, "excepthook", ignore_thread_error)
    running = Updater(UV, "0.4.0", tmp_path / LOCK_FILE, run=broken, read_version=lambda: "0.5.0")

    running.start()

    assert finished(running) == UpdateState.FAILED
    assert running.job().error == "The update stopped: unexpected"
    running.start()
    assert finished(running) == UpdateState.FAILED


def test_only_one_update_runs_at_a_time(tmp_path: Path) -> None:
    install = FakeInstall(code=1)
    install.release.clear()
    running = updater(tmp_path, install)
    running.start()

    with pytest.raises(ConflictError, match="An update is already running"):
        running.start()

    install.release.set()
    assert finished(running) == UpdateState.FAILED
    install.code = 0
    running.start()
    assert finished(running) == UpdateState.SUCCEEDED
    with pytest.raises(ConflictError, match="restart bussola"):
        running.start()
    assert len(install.calls) == 2


def test_another_bussola_updating_blocks_the_update(tmp_path: Path) -> None:
    lock = tmp_path / LOCK_FILE
    holder = subprocess.Popen(
        [
            sys.executable,
            "-I",
            "-c",
            "import os, sys, time; d = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT); os.lockf(d, os.F_LOCK, 0); print('locked', flush=True); time.sleep(30)",
            str(lock),
        ],
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert holder.stdout is not None
        assert holder.stdout.readline().strip() == "locked"
        install = FakeInstall()
        running = updater(tmp_path, install)

        with pytest.raises(ConflictError, match="Another bussola is installing an update"):
            running.start()

        assert install.calls == []
        assert running.job().state == UpdateState.IDLE
    finally:
        holder.kill()
        holder.wait()
    running.start()
    assert finished(running) == UpdateState.SUCCEEDED


def test_an_installation_that_cannot_update_itself_shows_the_command_instead(tmp_path: Path) -> None:
    manual = Installation(InstallMethod.PIP, PIP_COMMAND, note="pip is not installed in the environment bussola runs in")
    install = FakeInstall()

    with pytest.raises(ConflictError, match=re.escape("pip is not installed in the environment bussola runs in. Run pip install --upgrade bussola")):
        updater(tmp_path, install, installation=manual).start()

    assert install.calls == []


def test_long_output_keeps_its_end(tmp_path: Path) -> None:
    running = updater(tmp_path, FakeInstall(lines=["x" * 1000 + "\n"] * 100 + ["last line\n"]))

    running.start()

    assert finished(running) == UpdateState.SUCCEEDED
    output = running.job().output
    assert len(output) == MAX_OUTPUT_CHARACTERS
    assert output.endswith("last line\n")


def test_the_install_command_streams_its_output_and_exit_code() -> None:
    lines: list[str] = []

    code = run_command([sys.executable, "-I", "-c", "import sys; print('one'); print('two', file=sys.stderr); sys.exit(3)"], lines.append)

    assert code == 3
    assert sorted(lines) == ["one\n", "two\n"]


def test_a_hanging_install_command_is_stopped() -> None:
    started = time.monotonic()

    with pytest.raises(UpdateCommandError, match="longer than"):
        run_command([sys.executable, "-I", "-c", "import time; time.sleep(30)"], lambda _line: None, timeout=0.3)

    assert time.monotonic() - started < 5


SPAWN_CHILD = (
    "import subprocess, sys, time; "
    "child = subprocess.Popen([sys.executable, '-I', '-c', 'import time; time.sleep(60)']); "
    "print(child.pid, flush=True); time.sleep({parent_sleep})"
)


def is_running(pid: int) -> bool:
    try:
        state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
    except (OSError, IndexError):
        return False
    return state != "Z"


@pytest.mark.skipif(sys.platform != "linux", reason="reads the process state from /proc")
@pytest.mark.parametrize("parent_sleep", [30, 0])
def test_a_timeout_stops_every_process_the_install_command_started(parent_sleep: int) -> None:
    lines: list[str] = []
    started = time.monotonic()

    with pytest.raises(UpdateCommandError, match="longer than"):
        run_command([sys.executable, "-I", "-c", SPAWN_CHILD.format(parent_sleep=parent_sleep)], lines.append, timeout=1.0)

    assert time.monotonic() - started < 8
    child = int(lines[0])
    deadline = time.monotonic() + 5
    while is_running(child) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not is_running(child)


def test_a_missing_install_command_is_reported(tmp_path: Path) -> None:
    with pytest.raises(UpdateCommandError, match="Could not run"):
        run_command([str(tmp_path / "missing-uv")], lambda _line: None)


def test_the_installed_version_is_read_from_the_environment_bussola_runs_in(tmp_path: Path) -> None:
    assert version_reader(sys.executable)() == installed_version()
    assert version_reader(str(tmp_path / "missing-python"))() is None


def test_a_restart_needs_a_running_server() -> None:
    restarter = Restarter()
    stopped: list[bool] = []

    with pytest.raises(ConflictError, match="restart it by hand"):
        restarter.request()
    restarter.bind(lambda: stopped.append(True))
    restarter.request()

    assert (restarter.requested, stopped) == (True, [True])


def services(tmp_path: Path, install: FakeInstall, *, latest: str | None = "0.5.0", enabled: bool = True, installation: Installation = UV) -> Updates:
    cache = tmp_path / CACHE_FILE
    if latest is not None:
        cache.write_text(json.dumps({"checked_at": time.time(), "latest_version": latest, "succeeded": True}))
    checker = UpdateChecker(cache, "0.4.0", enabled=enabled, command=installation.command)
    return Updates(checker, updater(tmp_path, install, installation=installation))


def client_for(tmp_path: Path, updates: Updates) -> TestClient:
    return TestClient(create_app(AppSettings(data_dir=tmp_path / "data"), updates=updates))


def wait_for_job(client: TestClient) -> dict[str, object]:
    deadline = time.monotonic() + 5
    job = client.get("/api/updates/install").json()
    while job["state"] == "running" and time.monotonic() < deadline:
        time.sleep(0.01)
        job = client.get("/api/updates/install").json()
    return job


def test_the_update_runs_from_the_api_and_reports_its_progress(tmp_path: Path) -> None:
    install = FakeInstall()
    install.release.clear()
    client = client_for(tmp_path, services(tmp_path, install))
    assert client.get("/api/updates").json() | {"job": None} == client.get("/api/updates").json() | {
        "install_method": "uv",
        "can_install": True,
        "install_note": None,
        "can_restart": False,
        "update_available": True,
        "job": None,
    }

    started = client.post("/api/updates/install")
    assert started.status_code == 200, started.text
    assert started.json()["state"] == "running"
    deadline = time.monotonic() + 5
    while "Installed bussola" not in client.get("/api/updates/install").json()["output"] and time.monotonic() < deadline:
        time.sleep(0.01)
    assert client.post("/api/updates/install").status_code == 409
    install.release.set()

    job = wait_for_job(client)
    assert (job["state"], job["installed_version"]) == ("succeeded", "0.5.0")
    assert client.get("/api/updates").json()["job"]["state"] == "succeeded"
    assert client.post("/api/updates/install").json()["detail"] == "The update is installed: restart bussola to run it"


@pytest.mark.parametrize(
    ("latest", "enabled", "detail"),
    [("0.5.0", False, "The update check is turned off"), ("0.4.0", True, "bussola is up to date"), (None, True, "bussola is up to date")],
)
def test_the_api_installs_only_an_available_update_with_the_check_on(tmp_path: Path, latest: str | None, enabled: bool, detail: str) -> None:
    install = FakeInstall()
    client = client_for(tmp_path, services(tmp_path, install, latest=latest, enabled=enabled))

    response = client.post("/api/updates/install")

    assert (response.status_code, response.json()["detail"]) == (409, detail)
    assert install.calls == []


def test_the_api_refuses_an_installation_it_cannot_update_and_names_the_command(tmp_path: Path) -> None:
    manual = Installation(InstallMethod.UV, UV_COMMAND, note="uv is not on the PATH bussola runs with")
    install = FakeInstall()
    client = client_for(tmp_path, services(tmp_path, install, installation=manual))

    status = client.get("/api/updates").json()
    response = client.post("/api/updates/install")

    assert (status["can_install"], status["install_note"], status["update_command"]) == (False, "uv is not on the PATH bussola runs with", UV_COMMAND)
    assert response.status_code == 409
    assert UV_COMMAND in response.json()["detail"]
    assert install.calls == []


def test_a_restart_waits_for_a_successful_update_and_warns_before_stopping_ai_work(tmp_path: Path) -> None:
    updates = services(tmp_path, FakeInstall())
    stops: list[bool] = []
    application = create_app(AppSettings(data_dir=tmp_path / "data"), updates=updates)
    client = TestClient(application)

    assert client.post("/api/updates/restart", json={}).json()["detail"] == "Install the update before restarting"
    client.post("/api/updates/install")
    assert wait_for_job(client)["state"] == "succeeded"
    assert client.post("/api/updates/restart", json={}).json()["detail"] == "bussola was not started with `bussola serve`, so restart it by hand"
    with application.state.bussola.ai_calls.start("review-0") as kept:
        refused = client.post("/api/updates/restart", json={"force": True})
        assert (refused.status_code, refused.json()["detail"]) == (409, "bussola was not started with `bussola serve`, so restart it by hand")
        assert not kept.cancelled
    updates.restarter.bind(lambda: stops.append(True))

    with application.state.bussola.ai_calls.start("review-1") as cancellation:
        busy = client.post("/api/updates/restart", json={})
        assert (busy.status_code, busy.json()) == (409, {"detail": "1 AI action is running, and restarting stops it", "code": "restart_busy"})
        assert stops == []
        forced = client.post("/api/updates/restart", json={"force": True})
        assert forced.json() == {"restarting": True}
        assert cancellation.cancelled

    assert stops == [True]
    assert client.get("/api/updates").json()["can_restart"] is True


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def test_a_restart_request_stops_the_server_gracefully(tmp_path: Path) -> None:
    updates = services(tmp_path, FakeInstall())
    updates.updater.start()
    assert finished(updates.updater) == UpdateState.SUCCEEDED
    port = free_port()
    address = ServerAddress("127.0.0.1", port, "token")
    config = uvicorn.Config(create_app(AppSettings(data_dir=tmp_path / "data"), updates=updates), host="127.0.0.1", port=port, log_level="warning")
    server = serving.PublishedServer(config, tmp_path / "data", address, updates.restarter)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 10
    while not updates.restarter.available and time.monotonic() < deadline:
        time.sleep(0.01)

    request = urllib.request.Request(f"http://127.0.0.1:{port}/api/updates/restart", data=b"{}", headers={"Content-Type": "application/json"})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=10) as response:
        body = json.loads(response.read())
    thread.join(10)

    assert body == {"restarting": True}
    assert not thread.is_alive()
    assert updates.restarter.requested
    assert server.config.timeout_graceful_shutdown == RESTART_GRACE_SECONDS


class Exec:
    def __init__(self, error: OSError | None = None) -> None:
        self.calls: list[tuple[str, list[str], str | None]] = []
        self.error = error

    def __call__(self, path: str, arguments: list[str]) -> None:
        self.calls.append((path, arguments, os.environ.get("BUSSOLA_TOKEN")))
        if self.error is not None:
            raise self.error


def serve_once(*_args: object) -> None:
    return None


def restart_after_serving(_application: object, _data_dir: Path, _address: ServerAddress, restarter: Restarter) -> None:
    restarter.bind(lambda: None)
    restarter.request()


@pytest.mark.usefixtures("data_dir")
def test_serve_starts_the_new_version_on_the_same_port_and_token_after_a_restart(git_repo: GitFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    git_repo.commit({"a.txt": "a\n"})
    execs = Exec()
    monkeypatch.setenv("BUSSOLA_TOKEN", "kept-token")
    monkeypatch.setattr("bussola.cli.run_published", restart_after_serving)
    monkeypatch.setattr("os.execv", execs)

    result = CliRunner().invoke(cli_app, ["serve", "--port", "9124", "--host", "localhost", "--no-open", "--repo", str(git_repo.root)])

    assert result.exit_code == 0, result.output
    assert "Restarting bussola..." in result.output
    arguments = [sys.executable, "-m", "bussola", "serve", "--host", "localhost", "--port", "9124", "--repo", str(git_repo.root.resolve()), "--no-open"]
    assert execs.calls == [(sys.executable, arguments, "kept-token")]


@pytest.mark.usefixtures("data_dir")
def test_serve_says_how_to_start_again_when_the_restart_fails(git_repo: GitFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    git_repo.commit({"a.txt": "a\n"})
    monkeypatch.setenv("BUSSOLA_TOKEN", "kept-token")
    monkeypatch.setattr("bussola.cli.run_published", restart_after_serving)
    monkeypatch.setattr("os.execv", Exec(OSError("exec format error")))

    result = CliRunner().invoke(cli_app, ["serve", "--no-open", "--no-register", "--repo", str(git_repo.root)])

    assert result.exit_code == 1
    assert "could not restart bussola (exec format error). Start it again with `bussola serve`." in result.output


@pytest.mark.usefixtures("data_dir")
def test_serve_does_not_restart_unless_asked(git_repo: GitFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    git_repo.commit({"a.txt": "a\n"})
    execs = Exec()
    monkeypatch.setattr("bussola.cli.run_published", serve_once)
    monkeypatch.setattr("os.execv", execs)

    result = CliRunner().invoke(cli_app, ["serve", "--no-open", "--repo", str(git_repo.root)])

    assert result.exit_code == 0, result.output
    assert execs.calls == []
