import json
import threading
import time
from collections.abc import Generator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from typer.testing import CliRunner

from bussola import updates
from bussola.ai.config import UserAiConfig, load_user_config, save_user_ai_config
from bussola.app import create_app
from bussola.cli import app as cli_app
from bussola.config import AppSettings
from bussola.self_update import LOCK_FILE, UV_COMMAND, Installation, InstallMethod, Updater, Updates
from bussola.updates import (
    CACHE_FILE,
    CHECK_INTERVAL_SECONDS,
    RETRY_INTERVAL_SECONDS,
    ReleaseNotes,
    ReleaseSource,
    UpdateChecker,
    UpdateCheckError,
    fetch_latest_version,
    is_newer,
    parse_version,
    read_cache,
    update_check_enabled,
)
from tests.apiclient import ApiClient
from tests.gitrepo import GitFixture

NOW = 1_800_000_000.0
HOUR = 60 * 60


class FakePyPI:
    def __init__(self, *versions: str | Exception) -> None:
        self.answers = list(versions)
        self.calls = 0

    def __call__(self) -> str:
        self.calls += 1
        answer = self.answers[min(self.calls, len(self.answers)) - 1]
        if isinstance(answer, Exception):
            raise answer
        return answer


def skip_serving(*_args: object) -> None:
    return None


def services(cache: Path, running: UpdateChecker) -> Updates:
    installation = Installation(InstallMethod.UV, UV_COMMAND)
    return Updates(running, Updater(installation, running.current_version, cache.parent / LOCK_FILE))


def checker(cache: Path, fetch: FakePyPI, current: str | None = "0.4.0", *, enabled: bool = True) -> UpdateChecker:
    return UpdateChecker(cache, current, enabled=enabled, command=UV_COMMAND, source=ReleaseSource(latest=fetch))


@pytest.mark.parametrize(
    ("latest", "current", "newer"),
    [
        ("0.5.0", "0.4.0", True),
        ("0.4.1", "0.4.0", True),
        ("0.10.0", "0.9.0", True),
        ("1.0.0", "0.99.99", True),
        ("v0.5.0", "0.4.0", True),
        ("0.4.0", "0.4.0", False),
        ("0.4.0", "0.4.1", False),
        ("1.0", "1.0.0", False),
        ("0.5.0", "0.5.0rc1", True),
        ("0.5.0", "0.5.0.dev3", True),
        ("0.4.0.post1", "0.4.0", True),
        ("0.5.0rc1", "0.4.0", False),
        ("0.5.0.dev1", "0.4.0", False),
        ("not-a-version", "0.4.0", False),
        ("0.5.0", "unknown", False),
        (None, "0.4.0", False),
        ("0.5.0", None, False),
    ],
)
def test_versions_compare_by_number_not_by_text(latest: str | None, current: str | None, newer: bool) -> None:
    assert is_newer(latest, current) is newer


def test_pre_releases_sort_before_the_release() -> None:
    order = ["1.0.dev1", "1.0a1", "1.0a2", "1.0b1", "1.0rc1", "1.0", "1.0.post1", "1.0.1"]
    parsed = [parse_version(text) for text in order]

    assert all(version is not None for version in parsed)
    assert sorted(order, key=lambda text: parse_version(text) or 0) == order


def test_the_first_start_checks_and_later_starts_use_the_cache(tmp_path: Path) -> None:
    cache = tmp_path / CACHE_FILE
    pypi = FakePyPI("0.5.0")
    first = checker(cache, pypi)
    assert first.status().update_available is False

    first.check_if_due(NOW)
    first.check_if_due(NOW + HOUR)
    second = checker(cache, pypi)
    second.check_if_due(NOW + 2 * HOUR)

    assert pypi.calls == 1
    status = second.status()
    assert (status.latest_version, status.update_available) == ("0.5.0", True)
    assert status.release_url == "https://github.com/Spoki-App/bussola/releases/tag/v0.5.0"
    assert status.update_command == UV_COMMAND
    assert status.checked_at is not None
    assert status.checked_at.timestamp() == NOW


def test_the_check_runs_again_once_a_day(tmp_path: Path) -> None:
    pypi = FakePyPI("0.5.0", "0.6.0")
    running = checker(tmp_path / CACHE_FILE, pypi)

    running.check_if_due(NOW)
    running.check_if_due(NOW + CHECK_INTERVAL_SECONDS - 1)
    assert pypi.calls == 1

    running.check_if_due(NOW + CHECK_INTERVAL_SECONDS)
    assert pypi.calls == 2
    assert running.status().latest_version == "0.6.0"


def test_a_cache_from_the_future_does_not_stop_the_checks(tmp_path: Path) -> None:
    cache = tmp_path / CACHE_FILE
    pypi = FakePyPI("0.5.0")
    checker(cache, pypi).check_if_due(NOW + 10 * CHECK_INTERVAL_SECONDS)

    checker(cache, pypi).check_if_due(NOW)

    assert pypi.calls == 2


def test_offline_the_check_fails_quietly_keeps_the_last_answer_and_retries_after_an_hour(tmp_path: Path) -> None:
    cache = tmp_path / CACHE_FILE
    pypi = FakePyPI("0.5.0", UpdateCheckError("offline"))
    running = checker(cache, pypi)
    running.check_if_due(NOW)

    running.check_if_due(NOW + CHECK_INTERVAL_SECONDS)
    running.check_if_due(NOW + CHECK_INTERVAL_SECONDS + RETRY_INTERVAL_SECONDS - 1)

    assert pypi.calls == 2
    assert running.status().update_available is True
    saved = read_cache(cache)
    assert saved is not None
    assert (saved.latest_version, saved.succeeded) == ("0.5.0", False)

    running.check_if_due(NOW + CHECK_INTERVAL_SECONDS + RETRY_INTERVAL_SECONDS)
    assert pypi.calls == 3


def test_offline_on_the_first_start_shows_no_update(tmp_path: Path) -> None:
    running = checker(tmp_path / CACHE_FILE, FakePyPI(UpdateCheckError("offline")))

    running.check_if_due(NOW)

    status = running.status()
    assert (status.enabled, status.latest_version, status.update_available, status.release_url, status.update_command) == (True, None, False, None, None)


@pytest.mark.parametrize("content", ["", "{", "[]", '{"checked_at": "soon", "latest_version": "0.5.0", "succeeded": true}', '{"latest_version": "x"}'])
def test_an_unreadable_cache_is_ignored(tmp_path: Path, content: str) -> None:
    cache = tmp_path / CACHE_FILE
    cache.write_text(content)
    pypi = FakePyPI("0.5.0")

    running = checker(cache, pypi)
    running.check_if_due(NOW)

    assert pypi.calls == 1
    assert running.status().latest_version == "0.5.0"


def test_an_unwritable_cache_does_not_break_the_check(tmp_path: Path) -> None:
    blocker = tmp_path / "file"
    blocker.write_text("")
    running = checker(blocker / CACHE_FILE, FakePyPI("0.5.0"))

    running.check_if_due(NOW)

    assert running.status().update_available is True


def test_the_running_version_decides_whether_an_update_is_shown(tmp_path: Path) -> None:
    cache = tmp_path / CACHE_FILE
    checker(cache, FakePyPI("0.5.0")).check_if_due(NOW)

    assert checker(cache, FakePyPI(), current="0.5.0").status().update_available is False
    assert checker(cache, FakePyPI(), current="0.6.0").status().update_available is False


def test_a_disabled_check_never_reaches_the_network(tmp_path: Path) -> None:
    cache = tmp_path / CACHE_FILE
    checker(cache, FakePyPI("0.5.0")).check_if_due(NOW)
    pypi = FakePyPI("0.6.0")
    disabled = checker(cache, pypi, enabled=False)

    disabled.start()
    disabled.check_if_due(NOW + 10 * CHECK_INTERVAL_SECONDS)
    disabled.stop()

    assert pypi.calls == 0
    status = disabled.status()
    assert (status.enabled, status.current_version, status.latest_version, status.update_available) == (False, "0.4.0", None, False)


def test_without_a_known_running_version_nothing_is_checked(tmp_path: Path) -> None:
    pypi = FakePyPI("0.5.0")
    running = checker(tmp_path / CACHE_FILE, pypi, current=None)

    running.check_if_due(NOW)

    assert pypi.calls == 0
    assert running.status().enabled is False


@pytest.mark.parametrize("value", ["0", "false", "off", "no", "OFF", " 0 "])
def test_the_environment_variable_turns_the_check_off(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, value: str) -> None:
    monkeypatch.setenv("BUSSOLA_UPDATE_CHECK", value)

    assert update_check_enabled(tmp_path / "config.toml") is False


def test_the_check_is_on_by_default(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("BUSSOLA_UPDATE_CHECK")

    assert update_check_enabled(tmp_path / "config.toml") is True
    assert update_check_enabled(None) is True


@pytest.mark.parametrize(("content", "enabled"), [("[updates]\ncheck = false\n", False), ("[updates]\ncheck = true\n", True), ("[updates\n", False)])
def test_the_configuration_file_turns_the_check_off(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, content: str, enabled: bool) -> None:
    monkeypatch.delenv("BUSSOLA_UPDATE_CHECK")
    config = tmp_path / "config.toml"
    config.write_text(content)

    assert update_check_enabled(config) is enabled


@pytest.mark.parametrize("section", ["[updates]\nchek = false\n", '[updates]\ncheck = "maybe"\n'])
def test_saving_the_ai_settings_refuses_to_drop_an_invalid_update_setting(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, section: str) -> None:
    monkeypatch.delenv("BUSSOLA_UPDATE_CHECK")
    config = tmp_path / "config.toml"
    original = f'[ai]\nprovider = "claude-code"\n\n{section}'
    config.write_text(original)

    with pytest.raises(ValueError, match=r"Fix \[updates\] in .*config\.toml before saving"):
        save_user_ai_config(config, UserAiConfig(model="claude-opus-5-5"))

    assert config.read_text() == original
    assert update_check_enabled(config) is False


def test_the_settings_page_names_an_invalid_update_setting_instead_of_saving(tmp_path: Path, git_repo: GitFixture, data_dir: Path) -> None:
    config = tmp_path / "config.toml"
    original = '[ai]\nprovider = "claude-code"\n\n[updates]\nchek = false\n'
    config.write_text(original)
    api = ApiClient.create(git_repo, data_dir, config_file=config)

    body = api.call("PUT", "/ai/config", 400, {"provider": "claude-code", "model": "claude-opus-5-5"})

    assert "Fix [updates] in" in body["detail"]
    assert "chek" in body["detail"]
    assert config.read_text() == original


def test_saving_the_ai_settings_keeps_the_update_setting(tmp_path: Path) -> None:
    config = tmp_path / "config.toml"
    config.write_text('[ai]\nprovider = "claude-code"\n\n[updates]\ncheck = false\n')

    save_user_ai_config(config, UserAiConfig(model="claude-opus-5-5"))

    assert load_user_config(config).updates.check is False
    assert load_user_config(config).ai.model == "claude-opus-5-5"


def test_saving_the_ai_settings_keeps_an_update_setting_written_as_no(tmp_path: Path) -> None:
    config = tmp_path / "config.toml"
    config.write_text('[updates]\ncheck = "no"\n')

    save_user_ai_config(config, UserAiConfig(model="claude-opus-5-5"))

    assert load_user_config(config).updates.check is False


class PyPIHandler(BaseHTTPRequestHandler):
    status_code = 200
    body = b""
    delay = 0.0

    def do_GET(self) -> None:
        time.sleep(self.delay)
        self.send_response(self.status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(self.body)))
        self.end_headers()
        self.wfile.write(self.body)

    def log_request(self, code: int | str = "-", size: int | str = "-") -> None:
        return


@pytest.fixture
def pypi_server(monkeypatch: pytest.MonkeyPatch) -> Generator[type[PyPIHandler]]:
    handler = type("Handler", (PyPIHandler,), {})
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    monkeypatch.setenv("no_proxy", "*")
    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setattr(updates, "PYPI_URL", f"http://127.0.0.1:{server.server_address[1]}/pypi/bussola/json")
    monkeypatch.setattr(updates, "RELEASES_API_URL", f"http://127.0.0.1:{server.server_address[1]}/repos/bussola/releases")
    yield handler
    server.shutdown()
    server.server_close()


def test_the_latest_version_comes_from_pypi(pypi_server: type[PyPIHandler]) -> None:
    pypi_server.body = json.dumps({"info": {"name": "bussola", "version": "0.5.0"}, "releases": {}}).encode()

    assert fetch_latest_version() == "0.5.0"


@pytest.mark.parametrize(
    ("status_code", "body"),
    [(429, b'{"message": "Too many requests"}'), (503, b""), (200, b"<html>"), (200, b'{"info": {}}'), (200, b'{"info": {"version": "latest"}}')],
)
def test_pypi_errors_and_odd_answers_are_reported_as_failed_checks(pypi_server: type[PyPIHandler], status_code: int, body: bytes) -> None:
    pypi_server.status_code = status_code
    pypi_server.body = body

    with pytest.raises(UpdateCheckError):
        fetch_latest_version()


def test_a_slow_pypi_times_out_quickly(pypi_server: type[PyPIHandler]) -> None:
    pypi_server.delay = 2.0
    pypi_server.body = b'{"info": {"version": "0.5.0"}}'
    started = time.monotonic()

    with pytest.raises(UpdateCheckError):
        fetch_latest_version(timeout=0.2)

    assert time.monotonic() - started < 1.5


def test_an_unreachable_pypi_is_a_failed_check(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("no_proxy", "*")
    monkeypatch.setenv("NO_PROXY", "*")
    monkeypatch.setattr(updates, "PYPI_URL", "http://127.0.0.1:9/pypi/bussola/json")

    with pytest.raises(UpdateCheckError):
        fetch_latest_version(timeout=0.5)


def release(tag: str, body: str | None = None, *, draft: bool = False, prerelease: bool = False) -> dict[str, object]:
    return {"tag_name": tag, "body": body, "html_url": f"https://example.test/{tag}", "draft": draft, "prerelease": prerelease, "id": 1}


def test_release_notes_cover_every_release_after_the_running_one(pypi_server: type[PyPIHandler]) -> None:
    pypi_server.body = json.dumps(
        [
            release("v0.6.0", "Later"),
            release("v0.6.0rc1", "Candidate", prerelease=True),
            release("v0.5.1", "Draft", draft=True),
            release("v0.4.0", "### Fixed\n\n- Middle\n"),
            release("v0.5.0", "### Added\n\n- Newest"),
            release("v0.3.0", "Running"),
            release("v0.2.0", "Older"),
            release("nightly", "Not a version"),
        ]
    ).encode()

    notes = updates.fetch_release_notes("0.3.0", "0.5.0")

    assert [(entry.version, entry.notes, entry.url) for entry in notes] == [
        ("0.5.0", "### Added\n\n- Newest", "https://example.test/v0.5.0"),
        ("0.4.0", "### Fixed\n\n- Middle", "https://example.test/v0.4.0"),
    ]


@pytest.mark.parametrize(("status_code", "body"), [(403, b'{"message": "API rate limit exceeded"}'), (200, b"<html>"), (200, b'{"tag_name": "v0.5.0"}')])
def test_release_notes_that_cannot_be_loaded_are_an_error(pypi_server: type[PyPIHandler], status_code: int, body: bytes) -> None:
    pypi_server.status_code = status_code
    pypi_server.body = body

    with pytest.raises(UpdateCheckError):
        updates.fetch_release_notes("0.4.0", "0.5.0")


class FakeReleaseNotes:
    def __init__(self, *answers: list[ReleaseNotes] | Exception) -> None:
        self.answers = list(answers)
        self.calls: list[tuple[str | None, str]] = []

    def __call__(self, current: str | None, latest: str) -> list[ReleaseNotes]:
        self.calls.append((current, latest))
        answer = self.answers[min(len(self.calls), len(self.answers)) - 1]
        if isinstance(answer, Exception):
            raise answer
        return answer


def notes_client(tmp_path: Path, notes: FakeReleaseNotes, latest: str = "0.5.0", *, enabled: bool = True) -> TestClient:
    cache = tmp_path / CACHE_FILE
    checker(cache, FakePyPI(latest)).check_if_due(NOW)
    running = UpdateChecker(cache, "0.4.0", enabled=enabled, command=UV_COMMAND, source=ReleaseSource(latest=FakePyPI(), notes=notes))
    return TestClient(create_app(AppSettings(data_dir=tmp_path / "data"), updates=services(cache, running)))


def test_the_release_notes_are_loaded_only_when_asked_and_then_kept(tmp_path: Path) -> None:
    notes = FakeReleaseNotes([ReleaseNotes("0.5.0", "- New", "https://example.test/v0.5.0")])
    client = notes_client(tmp_path, notes)

    client.get("/api/updates")
    assert notes.calls == []
    first = client.get("/api/updates/notes")
    second = client.get("/api/updates/notes")

    assert first.status_code == 200
    assert first.json() == [{"version": "0.5.0", "notes": "- New", "url": "https://example.test/v0.5.0"}]
    assert second.json() == first.json()
    assert notes.calls == [("0.4.0", "0.5.0")]


def test_release_notes_that_fail_to_load_are_reported_and_tried_again(tmp_path: Path) -> None:
    notes = FakeReleaseNotes(UpdateCheckError("Could not load the release notes: offline"), [ReleaseNotes("0.5.0", "- New", "https://example.test/v0.5.0")])
    client = notes_client(tmp_path, notes)

    failed = client.get("/api/updates/notes")
    loaded = client.get("/api/updates/notes")

    assert (failed.status_code, failed.json()["detail"]) == (502, "Could not load the release notes: offline")
    assert loaded.status_code == 200
    assert len(notes.calls) == 2


def test_no_release_notes_are_loaded_without_an_update(tmp_path: Path) -> None:
    notes = FakeReleaseNotes([])
    client = notes_client(tmp_path, notes, latest="0.4.0")

    response = client.get("/api/updates/notes")

    assert (response.status_code, response.json()) == (200, [])
    assert notes.calls == []


def test_release_notes_are_refused_when_the_check_is_off(tmp_path: Path) -> None:
    notes = FakeReleaseNotes([])
    client = notes_client(tmp_path, notes, enabled=False)

    response = client.get("/api/updates/notes")

    assert response.status_code == 409
    assert notes.calls == []


def test_the_api_reports_the_update(tmp_path: Path) -> None:
    cache = tmp_path / CACHE_FILE
    checker(cache, FakePyPI("0.5.0")).check_if_due(NOW)
    client = TestClient(create_app(AppSettings(data_dir=tmp_path / "data"), updates=services(cache, checker(cache, FakePyPI()))))

    body = client.get("/api/updates").json()

    assert body == {
        "enabled": True,
        "current_version": "0.4.0",
        "latest_version": "0.5.0",
        "update_available": True,
        "release_url": "https://github.com/Spoki-App/bussola/releases/tag/v0.5.0",
        "update_command": UV_COMMAND,
        "checked_at": "2027-01-15T08:00:00Z",
        "install_method": "uv",
        "can_install": False,
        "install_note": None,
        "can_restart": False,
        "job": {"state": "idle", "output": "", "installed_version": None, "error": None, "started_at": None, "finished_at": None},
    }


def test_apps_built_without_the_setting_do_not_check(tmp_path: Path) -> None:
    with TestClient(create_app(AppSettings(data_dir=tmp_path / "data"))) as client:
        body = client.get("/api/updates").json()

    assert body["enabled"] is False
    assert body["update_available"] is False
    assert not (tmp_path / "data" / CACHE_FILE).exists()


def test_startup_does_not_wait_for_pypi_and_the_check_runs_in_the_background(tmp_path: Path) -> None:
    release = threading.Event()
    asked = threading.Event()

    def slow_pypi() -> str:
        asked.set()
        release.wait(5)
        return "0.5.0"

    running = UpdateChecker(tmp_path / CACHE_FILE, "0.4.0", enabled=True, source=ReleaseSource(latest=slow_pypi))
    with TestClient(create_app(AppSettings(data_dir=tmp_path / "data"), updates=services(tmp_path / CACHE_FILE, running))) as client:
        assert asked.wait(5)
        assert client.get("/api/updates").json()["update_available"] is False
        release.set()
        deadline = time.monotonic() + 5
        while not client.get("/api/updates").json()["update_available"] and time.monotonic() < deadline:
            time.sleep(0.01)

        assert client.get("/api/updates").json()["latest_version"] == "0.5.0"


def test_serve_prints_a_known_update_without_reaching_the_network(
    git_repo: GitFixture, data_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    git_repo.commit({"a.txt": "a\n"})
    data_dir.mkdir()
    (data_dir / CACHE_FILE).write_text(json.dumps({"checked_at": time.time(), "latest_version": "999.0.0", "succeeded": True}))
    monkeypatch.delenv("BUSSOLA_UPDATE_CHECK")
    monkeypatch.setenv("BUSSOLA_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.setattr("bussola.cli.run_published", skip_serving)

    def no_network(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("serve must not reach the network")

    monkeypatch.setattr("urllib.request.urlopen", no_network)

    result = CliRunner().invoke(cli_app, ["serve", "--no-open", "--repo", str(git_repo.root)])

    assert result.exit_code == 0, result.output
    assert "bussola 999.0.0 is available" in result.output
    assert "Update with: " in result.output


def test_serve_prints_nothing_when_the_check_is_off(git_repo: GitFixture, data_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    git_repo.commit({"a.txt": "a\n"})
    data_dir.mkdir()
    (data_dir / CACHE_FILE).write_text(json.dumps({"checked_at": time.time(), "latest_version": "999.0.0", "succeeded": True}))
    monkeypatch.setattr("bussola.cli.run_published", skip_serving)

    result = CliRunner().invoke(cli_app, ["serve", "--no-open", "--repo", str(git_repo.root)])

    assert result.exit_code == 0, result.output
    assert "is available" not in result.output
