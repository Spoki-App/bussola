from pathlib import Path

import pytest

from tests.apiclient import ApiClient
from tests.gitrepo import GitFixture


@pytest.fixture(autouse=True)
def no_update_check(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("BUSSOLA_UPDATE_CHECK", "off")


@pytest.fixture(autouse=True)
def opened_urls(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    opened: list[str] = []

    def open_url(url: str, *_args: object, **_kwargs: object) -> bool:
        opened.append(url)
        return True

    for target in ("bussola.cli.open_url", "bussola.handler.server.open_url", "webbrowser.open", "webbrowser.open_new", "webbrowser.open_new_tab"):
        monkeypatch.setattr(target, open_url)
    return opened


@pytest.fixture
def git_repo(tmp_path: Path) -> GitFixture:
    return GitFixture.create(tmp_path / "repo")


@pytest.fixture
def data_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "data"
    monkeypatch.setenv("BUSSOLA_DATA_DIR", str(path))
    return path


@pytest.fixture
def api(git_repo: GitFixture, data_dir: Path) -> ApiClient:
    return ApiClient.create(git_repo, data_dir)
