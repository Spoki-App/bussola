import os
import stat
import sys
from pathlib import Path

import pytest

from bussola.session_token import TOKEN_FILE, session_token


def test_the_token_is_made_once_and_kept_across_restarts(tmp_path: Path) -> None:
    first = session_token(tmp_path / "data")

    assert session_token(tmp_path / "data") == first
    assert (tmp_path / "data" / TOKEN_FILE).read_text() == first
    assert len(first) >= 32


def test_only_the_user_can_read_the_stored_token(tmp_path: Path) -> None:
    session_token(tmp_path)

    if sys.platform != "win32":
        assert stat.S_IMODE((tmp_path / TOKEN_FILE).stat().st_mode) == 0o600
    assert [path.name for path in tmp_path.iterdir()] == [TOKEN_FILE]


def test_renewing_replaces_the_stored_token(tmp_path: Path) -> None:
    old = session_token(tmp_path)

    new = session_token(tmp_path, renew=True)

    assert new != old
    assert session_token(tmp_path) == new


def test_a_damaged_token_file_is_replaced(tmp_path: Path) -> None:
    (tmp_path / TOKEN_FILE).write_text("short")

    token = session_token(tmp_path)

    assert token != "short"
    assert (tmp_path / TOKEN_FILE).read_text() == token


def test_a_token_written_by_another_process_first_wins(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    winner = "w" * 43
    original_link = os.link

    def link_after_another_process(source: str, target: str) -> None:
        Path(target).write_text(winner)
        original_link(source, target)

    monkeypatch.setattr("bussola.session_token.os.link", link_after_another_process)

    assert session_token(tmp_path) == winner
    assert (tmp_path / TOKEN_FILE).read_text() == winner


def test_an_unwritable_data_folder_still_gives_a_token(tmp_path: Path) -> None:
    blocked = tmp_path / "data"
    blocked.write_text("not a folder")

    first, second = session_token(blocked), session_token(blocked)

    assert len(first) >= 32
    assert first != second
