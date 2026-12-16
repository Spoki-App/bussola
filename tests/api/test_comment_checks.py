import re
import uuid
from pathlib import Path

import pytest

from bussola.ai.base import AiRequest
from tests.ai.fakes import ANTHROPIC_CONFIG, FakeProvider, fake_factory
from tests.apiclient import ApiClient, Json, comment_on
from tests.gitrepo import GitFixture

BASE = "def total(items):\n    return 0\n\n\ndef name():\n    return 'shop'\n"
FIRST = "def total(items):\n    return sum(items)\n\n\ndef name():\n    return 'store'\n"
SECOND = "def total(items):\n    return sum(items or [])\n\n\ndef name():\n    return 'store'\n"


def check(number: int, verdict: str = "addressed", reason: str = "`total` now accepts no items.") -> Json:
    return {"comment": f"comment-{number}", "verdict": verdict, "reason": reason}


@pytest.fixture
def config_file(tmp_path: Path) -> Path:
    path = tmp_path / "config" / "config.toml"
    path.parent.mkdir(parents=True)
    path.write_text(ANTHROPIC_CONFIG)
    return path


@pytest.fixture
def shop(git_repo: GitFixture) -> GitFixture:
    git_repo.commit({"app.py": BASE}, "base")
    git_repo.branch("feature")
    git_repo.commit({"app.py": FIRST}, "sum")
    return git_repo


def ai_client(git: GitFixture, data_dir: Path, config_file: Path, provider: FakeProvider) -> ApiClient:
    return ApiClient.create(git, data_dir, config_file, fake_factory(provider))


def push(api: ApiClient, review_id: int, content: str) -> None:
    api.git.commit({"app.py": content}, "more")
    assert api.refresh(review_id)["created"] is True


def run_check(api: ApiClient, review_id: int) -> Json:
    body = {"target": api.call("GET", "/ai")["target"], "call_id": uuid.uuid4().hex}
    return api.call("POST", f"/reviews/{review_id}/comments/check", 200, body)


def to_check(api: ApiClient, review_id: int) -> list[str]:
    return api.call("GET", f"/reviews/{review_id}")["comments_to_check"]


def section(tag: str, prompt: str) -> str:
    found = re.search(rf"<({tag}-[0-9a-f]{{16}})>\n(.*?)\n</\1>", prompt, re.DOTALL)
    assert found is not None, prompt
    return found.group(2)


def test_unsent_comments_written_before_new_commits_are_checked_with_the_code_then_and_now(shop: GitFixture, data_dir: Path, config_file: Path) -> None:
    provider = FakeProvider({"checks": [check(1)]})
    api = ai_client(shop, data_dir, config_file, provider)
    review_id = api.start_review()
    thread = comment_on(api, review_id, "app.py::total", 1, "What if items is None?")
    comment_id = thread["comments"][0]["id"]
    assert to_check(api, review_id) == []

    push(api, review_id, SECOND)

    assert to_check(api, review_id) == [comment_id]
    result = run_check(api, review_id)
    revision = api.call("GET", f"/reviews/{review_id}")["latest_revision"]["id"]
    expected = {"comment_id": comment_id, "thread_id": thread["id"], "verdict": "addressed", "reason": "`total` now accepts no items."}
    assert result == {"revision_id": revision, "checks": [expected], "failed": 0, "cancelled": False, "error": None}
    [request] = provider.requests
    assert request.name == "check_comments"
    assert section("comment", request.prompt) == "What if items is None?"
    assert section("lines", request.prompt) == "    return sum(items)"
    assert section("then", request.prompt) == "1: def total(items):\n2:     return sum(items)"
    assert section("now", request.prompt) == "1: def total(items):\n2:     return sum(items or [])"
    assert section("units", request.prompt) == "app.py: total"


def test_the_check_changes_and_sends_no_comment(shop: GitFixture, data_dir: Path, config_file: Path) -> None:
    api = ai_client(shop, data_dir, config_file, FakeProvider({"checks": [check(1)]}))
    review_id = api.start_review()
    comment_on(api, review_id, "app.py::total", 1)
    push(api, review_id, SECOND)
    before = api.call("GET", f"/reviews/{review_id}/threads")

    run_check(api, review_id)

    assert api.call("GET", f"/reviews/{review_id}/threads") == before
    assert api.call("GET", f"/reviews/{review_id}")["unsent_comments"] == 1


def test_comments_written_or_edited_on_the_latest_commits_are_left_out(shop: GitFixture, data_dir: Path, config_file: Path) -> None:
    api = ai_client(shop, data_dir, config_file, FakeProvider({"checks": []}))
    review_id = api.start_review()
    old, edited = (comment_on(api, review_id, "app.py::total", 1, body)["comments"][0]["id"] for body in ("Old", "Edited"))
    push(api, review_id, SECOND)
    comment_on(api, review_id, "app.py::total", 1, "New")
    api.call("PATCH", f"/comments/{edited}", 200, {"body": "Edited now"})

    assert to_check(api, review_id) == [old]


def test_a_unit_no_longer_in_the_pull_request_is_said_to_be_gone(shop: GitFixture, data_dir: Path, config_file: Path) -> None:
    provider = FakeProvider({"checks": [check(1)]})
    api = ai_client(shop, data_dir, config_file, provider)
    review_id = api.start_review()
    comment_on(api, review_id, "app.py::name", 1, "Why rename it?")
    push(api, review_id, SECOND.replace("'store'", "'shop'"))

    run_check(api, review_id)

    prompt = provider.requests[0].prompt
    assert "return 'store'" in section("then", prompt)
    assert "The pull request no longer changes this unit" in prompt
    assert "<now-" not in prompt


def test_the_model_can_look_up_code_and_a_comment_it_skips_counts_as_failed(shop: GitFixture, data_dir: Path, config_file: Path) -> None:
    def answer(request: AiRequest) -> Json:
        assert request.tools is not None
        request.tools.call("read_file", {"path": "app.py", "side": "after", "start_line": 1, "end_line": 2})
        return {"checks": [check(2, "relevant", "Still there.")]}

    api = ai_client(shop, data_dir, config_file, FakeProvider(answer))
    review_id = api.start_review()
    comment_on(api, review_id, "app.py::total", 1, "First")
    second = api.call("POST", f"/reviews/{review_id}/threads", 201, {"scope": "review", "body": "Please add tests"})
    push(api, review_id, SECOND)

    result = run_check(api, review_id)

    assert [(item["comment_id"], item["verdict"]) for item in result["checks"]] == [(second["comments"][0]["id"], "relevant")]
    assert (result["failed"], result["error"]) == (1, "The model did not check this comment")


def test_nothing_is_sent_to_the_model_when_no_comment_needs_a_check(shop: GitFixture, data_dir: Path, config_file: Path) -> None:
    provider = FakeProvider({"checks": []})
    api = ai_client(shop, data_dir, config_file, provider)
    review_id = api.start_review()
    comment_on(api, review_id, "app.py::total", 1)

    assert run_check(api, review_id)["checks"] == []
    assert provider.requests == []
