import os
import stat
import subprocess
import sys
import time
from collections.abc import Sequence
from pathlib import Path

import pytest
from click import unstyle
from fastapi import FastAPI
from typer.testing import CliRunner

from bussola.cli import app
from bussola.handler import registration, server, serving
from tests.apiclient import ApiClient
from tests.gitrepo import GitFixture

runner = CliRunner()


def test_status_prints_unit_states(git_repo: GitFixture, data_dir: Path) -> None:
    git_repo.commit({"app.py": "def f():\n    return 1\n"})
    git_repo.branch("feature")
    git_repo.commit({"app.py": "def f():\n    return 2\n"})

    result = runner.invoke(app, ["status", "feature", "--repo", str(git_repo.root)])

    assert result.exit_code == 0, result.output
    assert result.output.split() == ["new", "function", "app.py::f"]
    assert (data_dir / "bussola.db").is_file()


@pytest.mark.usefixtures("data_dir")
def test_status_uses_bussola_toml_base_branch(git_repo: GitFixture) -> None:
    git_repo.commit({".bussola.toml": 'base_branch = "trunk"\n', "a.txt": "a\n"})
    git_repo.branch("trunk")
    git_repo.branch("feature")
    git_repo.commit({"a.txt": "b\n"})

    result = runner.invoke(app, ["status", "feature", "--repo", str(git_repo.root)])

    assert result.exit_code == 0, result.output
    assert result.output.split() == ["new", "file", "a.txt"]


@pytest.mark.usefixtures("data_dir")
def test_refresh_reports_new_and_unchanged_revisions(git_repo: GitFixture) -> None:
    git_repo.commit({"a.txt": "a\n"})
    git_repo.branch("feature")
    git_repo.commit({"a.txt": "b\n"})
    arguments = ["refresh", "feature", "--base", "main", "--repo", str(git_repo.root)]

    first = runner.invoke(app, arguments)
    second = runner.invoke(app, arguments)

    assert first.output.startswith("Revision 1 (new)")
    assert second.output.startswith("Revision 1 (unchanged)")


@pytest.mark.usefixtures("data_dir")
def test_status_rejects_option_like_refs(git_repo: GitFixture) -> None:
    git_repo.commit({"a.txt": "a\n"})

    result = runner.invoke(app, ["status", "--repo", str(git_repo.root), "--base", "main", "--", "--output=/tmp/x"])

    assert result.exit_code == 2
    assert "Not a valid commit reference" in result.output


@pytest.mark.usefixtures("data_dir")
def test_bussola_toml_file_level_and_ignore_globs(git_repo: GitFixture) -> None:
    git_repo.commit({".bussola.toml": 'file_level = ["generated/*.py"]\nignore = ["docs/**"]\n', "a.txt": "a\n"})
    git_repo.branch("feature")
    git_repo.commit({"generated/models.py": "def f():\n    pass\n", "docs/guide.md": "hi\n", "app.py": "def g():\n    pass\n"})

    result = runner.invoke(app, ["status", "feature", "--base", "main", "--repo", str(git_repo.root)])

    assert sorted(result.output.splitlines()) == sorted(["new             function app.py::g", "new             file     generated/models.py"])


def test_install_and_uninstall_handler_apply_the_platform_registration(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    commands: list[tuple[str, ...]] = []
    handler = registration.linux_registration(("/usr/bin/python3", "-m", "bussola", "open-link"), tmp_path / "applications", (tmp_path / "mimeapps.list",))

    def record(argv: Sequence[str]) -> None:
        commands.append(tuple(argv))

    monkeypatch.setattr(registration, "current_registration", lambda: handler)
    monkeypatch.setattr(registration, "run_command", record)
    desktop = tmp_path / "applications" / "bussola-url-handler.desktop"

    installed = runner.invoke(app, ["install-handler"])

    assert installed.exit_code == 0, installed.output
    assert desktop.is_file()
    assert commands[1] == ("xdg-mime", "default", "bussola-url-handler.desktop", "x-scheme-handler/bussola")

    removed = runner.invoke(app, ["uninstall-handler"])

    assert removed.exit_code == 0, removed.output
    assert not desktop.exists()


def test_a_failed_install_says_how_to_clean_up(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    handler = registration.linux_registration(("/usr/bin/python3", "-m", "bussola", "open-link"), tmp_path / "applications", (tmp_path / "mimeapps.list",))

    def fail_default(argv: Sequence[str]) -> None:
        if "default" in argv:
            raise subprocess.CalledProcessError(1, list(argv), stderr="mimeapps.list is read-only")

    monkeypatch.setattr(registration, "current_registration", lambda: handler)
    monkeypatch.setattr(registration, "run_command", fail_default)

    result = runner.invoke(app, ["install-handler"])

    assert result.exit_code == 2
    assert "mimeapps.list is read-only\nIf anything was written, run `bussola uninstall-handler` to remove it." in result.output


def test_install_handler_reports_unsupported_platforms(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("sys.platform", "aix")

    result = runner.invoke(app, ["install-handler"])

    assert result.exit_code == 2
    assert "not supported on aix" in result.output


def test_open_link_refuses_invalid_links_before_looking_for_the_server_and_logs_why(data_dir: Path) -> None:
    result = runner.invoke(app, ["open-link", "bussola://review?repo=acme/widgets"])

    assert result.exit_code == 2
    assert "pr parameter" in result.output
    assert not (data_dir / "servers").exists()
    log = (data_dir / "open-link.log").read_text()
    assert "'bussola://review?repo=acme/widgets': The pr parameter must be a positive number" in log


def test_open_link_uses_the_data_dir_it_is_given_as_an_absolute_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    used: list[Path] = []

    def record(launcher: server.Launcher, _link: str) -> str:
        used.append(launcher.data_dir)
        return ""

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(server.Launcher, "open", record)

    result = runner.invoke(app, ["open-link", "--data-dir", "other", "bussola://"])

    assert result.exit_code == 0, result.output
    assert used == [tmp_path.resolve() / "other"]


def test_open_link_treats_everything_after_double_dash_as_the_link(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    opened: list[tuple[Path, str]] = []

    def record(launcher: server.Launcher, link: str) -> str:
        opened.append((launcher.data_dir, link))
        return ""

    monkeypatch.setattr(server.Launcher, "open", record)
    injected = 'bussola://x" --data-dir "/attacker'

    result = runner.invoke(app, ["open-link", "--data-dir", str(tmp_path), "--", injected])

    assert result.exit_code == 0, result.output
    assert opened == [(tmp_path.resolve(), injected)]


@pytest.mark.usefixtures("data_dir")
def test_serve_prints_a_reachable_address_when_listening_everywhere(git_repo: GitFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    git_repo.commit({"a.txt": "a\n"})

    def run(*_args: object) -> None:
        return None

    monkeypatch.setattr("bussola.cli.run_published", run)

    result = runner.invoke(app, ["serve", "--no-open", "--host", "::", "--repo", str(git_repo.root)])

    assert result.exit_code == 0, result.output
    assert "http://[::1]:8765/?token=" in result.output


@pytest.mark.usefixtures("data_dir")
def test_tests_never_open_a_real_browser(git_repo: GitFixture, monkeypatch: pytest.MonkeyPatch, opened_urls: list[str]) -> None:
    git_repo.commit({"a.txt": "a\n"})

    def run(*_args: object) -> None:
        return None

    monkeypatch.setattr("bussola.cli.run_published", run)
    monkeypatch.setattr("bussola.cli.BROWSER_OPEN_DELAY_SECONDS", 0.0)
    monkeypatch.setenv("BUSSOLA_TOKEN", "kept-token")

    result = runner.invoke(app, ["serve", "--port", "9124", "--repo", str(git_repo.root)])
    deadline = time.monotonic() + 5
    while not opened_urls and time.monotonic() < deadline:
        time.sleep(0.01)

    assert result.exit_code == 0, result.output
    assert opened_urls == ["http://127.0.0.1:9124/?token=kept-token"]


@pytest.mark.usefixtures("data_dir")
def test_serve_accepts_a_bracketed_ipv6_host(git_repo: GitFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    git_repo.commit({"a.txt": "a\n"})

    def run(*_args: object) -> None:
        return None

    monkeypatch.setattr("bussola.cli.run_published", run)

    result = runner.invoke(app, ["serve", "--no-open", "--host", "[::1]", "--repo", str(git_repo.root)])

    assert result.exit_code == 0, result.output
    assert "warning" not in result.output
    assert "http://[::1]:8765/?token=" in result.output


def test_serve_refuses_port_0() -> None:
    result = runner.invoke(app, ["serve", "--no-open", "--port", "0"])

    assert result.exit_code == 2
    assert "--port" in unstyle(result.output)


@pytest.mark.usefixtures("data_dir")
def test_serve_exits_quietly_on_ctrl_c(git_repo: GitFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    git_repo.commit({"a.txt": "a\n"})

    def interrupted(_self: serving.PublishedServer) -> None:
        raise KeyboardInterrupt

    monkeypatch.setattr(serving.PublishedServer, "run", interrupted)

    result = runner.invoke(app, ["serve", "--no-open", "--repo", str(git_repo.root)])

    assert result.exit_code == 0, result.output
    assert "Aborted" not in result.output


def test_open_link_log_stays_small(data_dir: Path) -> None:
    data_dir.mkdir()
    (data_dir / "open-link.log").write_text("x" * 2_000_000)

    runner.invoke(app, ["open-link", "bussola://review?repo=" + "a" * 5000])

    log = (data_dir / "open-link.log").read_text()
    assert len(log) < 1000
    assert log.count("\n") == 1
    if sys.platform != "win32":
        assert stat.S_IMODE((data_dir / "open-link.log").stat().st_mode) == 0o600


def test_open_link_logs_unexpected_failures_too(data_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(_launcher: server.Launcher, _link: str) -> str:
        raise FileNotFoundError("python is gone")

    monkeypatch.setattr(server.Launcher, "open", fail)

    result = runner.invoke(app, ["open-link", "bussola://"])

    assert result.exit_code != 0
    assert "'bussola://': python is gone" in (data_dir / "open-link.log").read_text()


def test_serve_registers_the_folder_unless_told_not_to(git_repo: GitFixture, data_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    git_repo.commit({"a.txt": "a\n"})
    published: list[server.ServerAddress] = []

    def run(_application: FastAPI, _data_dir: Path, address: server.ServerAddress, _restarter: object = None) -> None:
        published.append(address)

    monkeypatch.setenv("BUSSOLA_TOKEN", "fixed-token")
    monkeypatch.setattr("bussola.cli.run_published", run)
    repos = ApiClient.create(git_repo, data_dir)

    skipped = runner.invoke(app, ["serve", "--no-open", "--no-register", "--port", "9123", "--repo", str(git_repo.root)])
    assert repos.call("GET", "/repos") == []
    assert "BUSSOLA_TOKEN" not in os.environ
    monkeypatch.setenv("BUSSOLA_TOKEN", "fixed-token")
    registered = runner.invoke(app, ["serve", "--no-open", "--port", "9123", "--repo", str(git_repo.root)])

    assert skipped.exit_code == registered.exit_code == 0, skipped.output + registered.output
    assert "http://127.0.0.1:9123/?token=fixed-token" in registered.output
    assert [repo["path"] for repo in repos.call("GET", "/repos")] == [str(git_repo.root)]
    assert published == [server.ServerAddress("127.0.0.1", 9123, "fixed-token")] * 2


def _complete(words: str) -> list[str]:
    env = {"_BUSSOLA_COMPLETE": "complete_bash", "COMP_WORDS": words, "COMP_CWORD": str(len(words.split(" ")) - 1)}
    result = runner.invoke(app, [], env=env, prog_name="bussola")
    assert result.exit_code == 0, result.output
    return result.output.split()


def _repo_with_branches(git_repo: GitFixture) -> GitFixture:
    git_repo.commit({"a.txt": "a\n"})
    git_repo.git("branch", "feature/x")
    git_repo.git("update-ref", "refs/remotes/origin/feature/y", "HEAD")
    git_repo.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/feature/y")
    return git_repo


def test_completes_local_then_remote_branches_of_the_current_repository(git_repo: GitFixture, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(_repo_with_branches(git_repo).root)

    assert _complete("bussola status ") == ["feature/x", "main", "origin/feature/y"]
    assert _complete("bussola refresh feature/x --base f") == ["feature/x"]


def test_completes_branches_of_the_repo_option(git_repo: GitFixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    root = _repo_with_branches(git_repo).root

    assert _complete(f"bussola status --repo {root} origin/") == ["origin/feature/y"]
    assert _complete(f"bussola refresh --repo {root} x --base ma") == ["main"]


def test_completes_branches_of_a_repo_option_under_the_home_folder(git_repo: GitFixture, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.chdir(tmp_path)
    _repo_with_branches(git_repo)

    assert _complete("bussola status --repo ~/repo feature/") == ["feature/x"]


def test_completes_no_branches_outside_a_repository(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)

    assert _complete("bussola status ") == []
    assert _complete(f"bussola status --repo {tmp_path / 'missing'} ") == []


def test_completes_commands_and_options() -> None:
    assert _complete("bussola ") == ["serve", "open-link", "install-handler", "uninstall-handler", "new-token", "status", "refresh"]
    assert _complete("bussola refresh --") == ["--base", "--repo", "--fetch", "--help"]


def test_completion_loads_none_of_the_review_storage_or_web_modules(git_repo: GitFixture) -> None:
    git_repo.commit({"a.txt": "a\n"})
    heavy = ("alembic", "fastapi", "sqlalchemy", "bussola.app", "bussola.storage.models")
    script = (
        "import sys\n"
        "from bussola.cli import app\n"
        "try:\n"
        "    app(prog_name='bussola')\n"
        "except SystemExit:\n"
        "    pass\n"
        f"print(sorted(name for name in {heavy!r} if name in sys.modules))\n"
    )
    env = {**os.environ, "_BUSSOLA_COMPLETE": "complete_bash", "COMP_WORDS": "bussola status ", "COMP_CWORD": "2"}

    result = subprocess.run([sys.executable, "-P", "-c", script], cwd=git_repo.root, env=env, capture_output=True, text=True, check=False)

    assert result.stdout.split() == ["main", "[]"], result.stderr


def test_serve_keeps_the_session_token_across_restarts_until_a_new_one_is_made(git_repo: GitFixture, data_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    git_repo.commit({"a.txt": "a\n"})
    published: list[server.ServerAddress] = []

    def run(_application: FastAPI, _data_dir: Path, address: server.ServerAddress, _restarter: object = None) -> None:
        published.append(address)

    monkeypatch.delenv("BUSSOLA_TOKEN", raising=False)
    monkeypatch.setattr("bussola.cli.run_published", run)
    serve = ["serve", "--no-open", "--no-register", "--repo", str(git_repo.root)]

    results = [runner.invoke(app, serve), runner.invoke(app, serve), runner.invoke(app, ["new-token"]), runner.invoke(app, serve)]

    assert all(result.exit_code == 0 for result in results), [result.output for result in results]
    first, restarted, renewed = (address.token for address in published)
    assert first == restarted
    assert f"?token={first}" in results[1].output
    assert "Restart bussola" in results[2].output
    assert renewed != first
    assert renewed == (data_dir / "session-token").read_text()
