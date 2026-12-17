import dataclasses
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from bussola.ai.base import AiRequest
from bussola.forge.base import Conversation
from bussola.forge.github import GitHubAdapter
from tests.ai.fakes import ANTHROPIC_CONFIG, FakeProvider, fake_factory
from tests.apiclient import ApiClient, Json, comment_on
from tests.forge.conftest import FIRST, SECOND, GitHubSandbox
from tests.gitrepo import GitFixture

STAMP = "2026-10-28T10:00:00Z"
GITHUB_TIME = "%Y-%m-%dT%H:%M:%SZ"


def note(remote_id: int, login: str, body: str) -> dict[str, Any]:
    return {
        "databaseId": remote_id,
        "author": {"login": login},
        "body": body,
        "createdAt": STAMP,
        "submittedAt": STAMP,
        "url": f"https://github.com/acme/widgets/pull/7#c{remote_id}",
    }


def edited(item: dict[str, Any], body: str) -> dict[str, Any]:
    return {**item, "body": body, "updatedAt": datetime.now(UTC).strftime(GITHUB_TIME)}


def review_thread(line: int | None, *notes: dict[str, Any], resolved: bool = False) -> dict[str, Any]:
    thread_id = f"PRRT_{notes[0]['databaseId']}" if notes else "PRRT_empty"
    comments = {"nodes": list(notes)}
    return {"id": thread_id, "isResolved": resolved, "path": "app.py", "line": line, "startLine": line, "diffSide": "RIGHT", "comments": comments}


SUMMARIES = [note(77, "carol", "Looks good overall"), note(78, "carol", "")]


def set_conversation(
    github: GitHubSandbox, threads: list[dict[str, Any]], comments: list[dict[str, Any]] | None = None, reviews: list[dict[str, Any]] = SUMMARIES
) -> None:
    conversation = {"reviewThreads": threads, "comments": comments or [], "reviews": reviews}
    github.fake_gh.configure(conversation=conversation, viewer="alice-gh")


def start_review(api: ApiClient) -> int:
    repo = api.call("POST", "/repos", 201, {"path": str(api.git.root)})["id"]
    return api.call("POST", f"/repos/{repo}/pulls/7/review", 201)["id"]


def threads(api: ApiClient, review: int) -> list[Json]:
    return api.call("GET", f"/reviews/{review}/threads")


def test_github_comments_are_imported_when_reviewing_a_pull_request(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"), note(502, "alice-gh", "Because"))], [note(900, "bob", "Nice PR")])

    review = start_review(api)

    imported = threads(api, review)
    inline = next(thread for thread in imported if thread["scope"] == "unit")
    assert (inline["qualified_name"], inline["anchor"]["file_line"]) == ("total", 2)
    assert [(comment["author"]["name"], comment["body"], comment["mine"]) for comment in inline["comments"]] == [
        ("bob", "Why sum?", False),
        ("Alice", "Because", True),
    ]
    assert inline["comments"][0]["remote_url"] == "https://github.com/acme/widgets/pull/7#c501"
    assert sorted(comment["body"] for thread in imported if thread["scope"] == "review" for comment in thread["comments"]) == ["Looks good overall", "Nice PR"]
    assert [(thread["scope"], thread["resolvable"]) for thread in imported if thread["scope"] == "review"] == [("review", False)] * 2
    assert api.call("GET", f"/reviews/{review}")["open_threads"] == 1
    assert api.call("GET", f"/reviews/{review}")["unsent_comments"] == 0


def test_syncing_again_adds_only_new_replies_and_follows_resolution(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    first = note(501, "bob", "Why sum?")
    set_conversation(github, [review_thread(2, first)])
    review = start_review(api)
    repo = api.call("GET", "/repos")[0]["id"]

    set_conversation(github, [review_thread(2, first, note(503, "bob", "Never mind"), resolved=True)])
    api.call("POST", f"/repos/{repo}/pulls/sync")

    inline = next(thread for thread in threads(api, review) if thread["scope"] == "unit")
    assert [comment["body"] for comment in inline["comments"]] == ["Why sum?", "Never mind"]
    assert inline["status"] == "resolved"
    assert len(threads(api, review)) == 2


def test_outdated_github_comments_become_file_threads(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(None, note(501, "bob", "This was on old code"))])

    review = start_review(api)

    file_thread = next(thread for thread in threads(api, review) if thread["scope"] == "file")
    assert (file_thread["path"], file_thread["comments"][0]["body"]) == ("app.py", "This was on old code")
    assert not file_thread["outdated"]


def test_a_comment_that_becomes_outdated_on_github_is_marked_at_the_next_sync(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    gone = review_thread(None, note(501, "bob", "This was on old code"))
    placed = review_thread(2, note(502, "bob", "Why sum?"))
    set_conversation(github, [gone, placed])
    review = start_review(api)

    set_conversation(github, [{**gone, "isOutdated": True}, {**placed, "isOutdated": True}])
    sync(api, review)

    outdated = {thread["scope"]: thread["outdated"] for thread in threads(api, review) if thread["scope"] != "review"}
    assert outdated == {"file": True, "unit": False}

    set_conversation(github, [{**gone, "line": 2, "startLine": 2}, placed])
    sync(api, review)

    assert [thread["outdated"] for thread in threads(api, review) if thread["scope"] == "unit"] == [False, False]


def test_lines_are_not_anchored_when_github_has_another_head(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    github.fake_gh.configure(prs=[{**github.fake_gh.state()["prs"][0], "headRefOid": "0" * 40}])
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])

    review = start_review(api)

    assert {thread["scope"] for thread in threads(api, review)} == {"file", "review"}


def test_a_comment_imported_before_its_commit_is_placed_on_its_line_once_the_commit_arrives(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [])
    review = start_review(api)
    github.open_pull_request({"app.py": SECOND})
    set_conversation(github, [review_thread(2, note(601, "bob", "Why zero?"))])
    sync(api, review)
    assert {thread["scope"] for thread in threads(api, review)} == {"file", "review"}

    api.call("POST", f"/reviews/{review}/refresh", body={"fetch": True})

    inline = inline_thread(api, review)
    assert (inline["qualified_name"], inline["anchor"]["file_line"], inline["comments"][0]["body"]) == ("total", 2, "Why zero?")
    assert len(threads(api, review)) == 2


def test_reply_in_bussola_to_an_imported_thread_is_sent_as_a_github_reply(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])
    review = start_review(api)
    inline = next(thread for thread in threads(api, review) if thread["scope"] == "unit")
    api.call("POST", f"/threads/{inline['id']}/comments", 201, {"body": "Because it is shorter"})
    github.fake_gh.configure(files=[{"filename": "app.py", "patch": "@@ -1,2 +1,2 @@\n def total(items):\n-    return 0\n+    return sum(items)\n"}])
    github.fake_gh.clear_log()

    api.call("POST", f"/reviews/{review}/sync")

    reply = github.fake_gh.api_posts("/replies")[0]
    assert reply["args"][3].endswith("/comments/501/replies")
    assert reply["input"] == {"body": "Because it is shorter"}
    assert github.fake_gh.api_posts("/reviews") == []


def test_check_with_fetch_on_a_pull_request_review_imports_new_comments(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [])
    review = start_review(api)

    github.open_pull_request({"app.py": SECOND})
    set_conversation(github, [review_thread(2, note(601, "bob", "Better"))])
    api.call("POST", f"/reviews/{review}/refresh", body={"fetch": True})

    inline = next(thread for thread in threads(api, review) if thread["scope"] == "unit")
    assert inline["comments"][0]["body"] == "Better"


def sync(api: ApiClient, review: int) -> Json:
    return api.call("POST", f"/reviews/{review}/forge/sync")


def inline_thread(api: ApiClient, review: int) -> Json:
    return next(thread for thread in threads(api, review) if thread["scope"] == "unit")


def test_sync_brings_new_replies_and_resolution_and_reports_changes(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    first = note(501, "bob", "Why sum?")
    set_conversation(github, [review_thread(2, first)])
    review = start_review(api)

    assert sync(api, review) == {"changes": 0, "new_commits": False, "state": "OPEN"}

    set_conversation(github, [review_thread(2, first, note(503, "bob", "Never mind"), resolved=True)])
    assert sync(api, review)["changes"] == 2
    inline = inline_thread(api, review)
    assert [comment["body"] for comment in inline["comments"]] == ["Why sum?", "Never mind"]
    assert inline["status"] == "resolved"


@pytest.mark.parametrize("state", ["MERGED", "CLOSED"])
def test_sync_keeps_the_state_of_the_pull_request_on_the_review(api: ApiClient, github: GitHubSandbox, state: str) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [])
    review = start_review(api)

    github.open_pull_request({"app.py": FIRST}, state=state)

    assert sync(api, review)["state"] == state
    assert api.call("GET", f"/reviews/{review}")["pull_request"]["state"] == state

    github.open_pull_request({"app.py": FIRST})

    assert sync(api, review)["state"] == "OPEN"
    assert api.call("GET", f"/reviews/{review}")["pull_request"]["state"] == "OPEN"


def test_sync_reports_new_commits_without_fetching_them(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [])
    review = start_review(api)
    github.open_pull_request({"app.py": SECOND})

    assert sync(api, review)["new_commits"] is True
    assert api.call("GET", f"/reviews/{review}")["latest_revision"]["number"] == 1


def test_new_commits_and_comments_can_be_received_without_sending_mine(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [])
    review = start_review(api)
    sent = comment_on(api, review, "app.py::total", 1, "Sent")["comments"][0]["id"]
    api.call("POST", f"/reviews/{review}/sync")
    kept = comment_on(api, review, "app.py::total", 1, "Kept")["comments"][0]["id"]
    github.open_pull_request({"app.py": SECOND})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])
    github.fake_gh.clear_log()

    received = api.call("POST", f"/reviews/{review}/refresh", body={"fetch": True})

    assert (received["created"], received["warning"]) == (True, None)
    detail = api.call("GET", f"/reviews/{review}")
    assert (detail["unsent_comments"], detail["comments_to_check"]) == (1, [kept])
    assert sent not in detail["comments_to_check"]
    assert "Why sum?" in [comment["body"] for thread in threads(api, review) for comment in thread["comments"]]
    assert github.fake_gh.api_posts("/reviews") == []


def test_sync_follows_comments_edited_on_github(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])
    review = start_review(api)

    set_conversation(github, [review_thread(2, edited(note(501, "bob", "Why sum?"), "Why sum and not len?"))])
    assert sync(api, review)["changes"] == 1

    comment = inline_thread(api, review)["comments"][0]
    assert comment["body"] == "Why sum and not len?"
    assert comment["edited_at"] is not None
    assert api.call("GET", f"/reviews/{review}")["unsent_comments"] == 0


def test_local_edits_are_not_overwritten_by_github(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "alice-gh", "Why sum?"))])
    review = start_review(api)
    comment_id = inline_thread(api, review)["comments"][0]["id"]
    api.call("PATCH", f"/comments/{comment_id}", body={"body": "Why sum? Edited here"})

    set_conversation(github, [review_thread(2, edited(note(501, "alice-gh", "Why sum?"), "Edited on GitHub"))])
    sync(api, review)

    assert inline_thread(api, review)["comments"][0]["body"] == "Why sum? Edited here"


def test_resolving_an_imported_thread_resolves_it_on_github(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])
    review = start_review(api)
    thread_id = inline_thread(api, review)["id"]

    api.call("PATCH", f"/threads/{thread_id}", body={"status": "resolved"})
    sync(api, review)
    assert inline_thread(api, review)["status"] == "resolved"

    api.call("PATCH", f"/threads/{thread_id}", body={"status": "open"})
    sync(api, review)
    assert inline_thread(api, review)["status"] == "open"

    mutations = [arg for call in github.fake_gh.calls() for arg in call["args"] if "ReviewThread(input" in arg]
    assert ["unresolveReviewThread" in mutation for mutation in mutations] == [False, True]
    assert all("threadId=PRRT_501" in call["args"] for call in github.fake_gh.calls() if any("ReviewThread(input" in arg for arg in call["args"]))


def test_resolving_a_thread_that_is_not_on_github_stays_local(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [])
    review = start_review(api)
    thread = api.call("POST", f"/reviews/{review}/threads", 201, {"scope": "file", "path": "app.py", "body": "Split this file?"})
    github.fake_gh.clear_log()

    assert api.call("PATCH", f"/threads/{thread['id']}", body={"status": "resolved"})["status"] == "resolved"
    assert github.fake_gh.calls() == []


def test_a_failed_resolution_on_github_keeps_the_thread_open(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])
    review = start_review(api)
    thread_id = inline_thread(api, review)["id"]
    github.fake_gh.configure(fail_resolve=True)

    api.call("PATCH", f"/threads/{thread_id}", 502, {"status": "resolved"})

    assert inline_thread(api, review)["status"] == "open"


def test_the_ai_chat_reads_a_comment_outdated_on_github_as_outdated(git_repo: GitFixture, data_dir: Path, tmp_path: Path, github: GitHubSandbox) -> None:
    config_file = tmp_path / "config.toml"
    config_file.write_text(ANTHROPIC_CONFIG)
    results: list[str] = []

    def answer(request: AiRequest) -> Json:
        assert request.tools is not None
        results.append(request.tools.call("read_comments", {"path": "app.py", "unit": None, "status": "open"}).text)
        return {"answer": "One is outdated."}

    api = ApiClient.create(git_repo, data_dir, config_file, fake_factory(FakeProvider(answer)))
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [{**review_thread(None, note(501, "bob", "This was on old code")), "isOutdated": True}])
    review = start_review(api)

    message: Json = {"target": api.call("GET", "/ai")["target"], "message": "What is open?", "snippets": [], "call_id": "1" * 32}
    api.call("POST", f"/reviews/{review}/ai-chat", body=message)

    assert results[0].startswith("On app.py, on lines that changed since (open, outdated), thread ")


def test_the_ai_chat_resolves_threads_on_github_with_one_read_of_the_comments(
    git_repo: GitFixture, data_dir: Path, tmp_path: Path, github: GitHubSandbox
) -> None:
    config_file = tmp_path / "config.toml"
    config_file.write_text(ANTHROPIC_CONFIG)
    changes: list[Json] = []

    def answered(_: AiRequest) -> Json:
        return {"answer": "Done.", "thread_changes": changes}

    api = ApiClient.create(git_repo, data_dir, config_file, fake_factory(FakeProvider(answered, answered)))
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?")), review_thread(1, note(502, "bob", "Why total?"))])
    review = start_review(api)
    ids = [thread["id"] for thread in threads(api, review) if thread["scope"] == "unit"]
    message: Json = {"target": api.call("GET", "/ai")["target"], "message": "Resolve them", "snippets": []}
    github.fake_gh.configure(fail_resolve=True)
    changes += [{"thread": thread_id, "status": "resolved"} for thread_id in ids]

    _, failed = api.call("POST", f"/reviews/{review}/ai-chat", body={**message, "call_id": "1" * 32})

    assert all(change["error"] for change in failed["changes"])
    assert {thread["status"] for thread in threads(api, review)} == {"open"}

    github.fake_gh.configure(fail_resolve=False)
    github.fake_gh.clear_log()
    _, answer = api.call("POST", f"/reviews/{review}/ai-chat", body={**message, "call_id": "2" * 32})

    assert [change["error"] for change in answer["changes"]] == [None, None]
    queries = [arg for call in github.fake_gh.calls() for arg in call["args"] if arg.startswith("query=")]
    assert sum("resolveReviewThread(input" in query for query in queries) == 2
    assert sum("query Conversation(" in query for query in queries) == 1


def test_the_first_read_of_a_small_pull_request_is_one_call(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])
    repo = api.call("POST", "/repos", 201, {"path": str(api.git.root)})["id"]
    github.fake_gh.clear_log()

    api.call("POST", f"/repos/{repo}/pulls/7/review", 201)

    assert [call["args"][:2] for call in github.fake_gh.calls() if call["args"][:2] == ["api", "graphql"]] == [["api", "graphql"]]


def test_a_sync_with_nothing_new_reads_no_comment_again(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))], [note(900, "bob", "Nice PR")])
    review = start_review(api)
    github.fake_gh.configure(served=[])
    github.fake_gh.clear_log()

    assert sync(api, review)["changes"] == 0

    calls = [call["args"] for call in github.fake_gh.calls()]
    assert [args[1] if args[1] == "graphql" else args[-1].split("?")[0] for args in calls] == [
        "graphql",
        "repos/acme/widgets/issues/7/comments",
        "repos/acme/widgets/pulls/7/comments",
    ]
    assert github.fake_gh.state()["served"] == []


def comment_states(thread: Json) -> list[tuple[str, bool]]:
    return [(comment["body"], comment["deleted"]) for comment in thread["comments"]]


def review_scope_bodies(api: ApiClient, review: int) -> list[str]:
    return sorted(comment["body"] for thread in threads(api, review) if thread["scope"] == "review" for comment in thread["comments"])


def test_comments_removed_on_github_are_removed_at_sync(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    first = note(501, "bob", "Why sum?")
    set_conversation(github, [review_thread(2, first, note(502, "alice-gh", "Because"))], [note(900, "bob", "Nice PR")])
    review = start_review(api)
    assert review_scope_bodies(api, review) == ["Looks good overall", "Nice PR"]

    set_conversation(github, [review_thread(2, first)], reviews=[])
    assert sync(api, review)["changes"] == 3

    assert comment_states(inline_thread(api, review)) == [("Why sum?", False), ("", True)]
    assert review_scope_bodies(api, review) == []

    set_conversation(github, [], reviews=[])
    assert sync(api, review)["changes"] == 1
    assert threads(api, review) == []


def test_a_reply_sent_from_bussola_and_removed_on_github_is_removed_at_sync(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    first = note(501, "bob", "Why sum?")
    set_conversation(github, [review_thread(2, first)])
    review = start_review(api)
    api.call("POST", f"/threads/{inline_thread(api, review)['id']}/comments", 201, {"body": "Because it is shorter"})
    api.call("POST", f"/reviews/{review}/sync")
    assert github.fake_gh.api_posts("/replies")
    assert api.call("GET", f"/reviews/{review}")["unsent_comments"] == 0

    assert sync(api, review)["changes"] == 1

    assert comment_states(inline_thread(api, review)) == [("Why sum?", False), ("", True)]


def test_comments_written_only_in_bussola_stay_at_sync(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [])
    review = start_review(api)
    api.call("POST", f"/reviews/{review}/threads", 201, {"scope": "file", "path": "app.py", "body": "Split this file?"})

    assert sync(api, review)["changes"] == 0

    file_thread = next(thread for thread in threads(api, review) if thread["scope"] == "file")
    assert comment_states(file_thread) == [("Split this file?", False)]


def test_a_local_reply_stays_when_the_github_comment_it_answers_is_removed(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])
    review = start_review(api)
    api.call("POST", f"/threads/{inline_thread(api, review)['id']}/comments", 201, {"body": "Because it is shorter"})

    set_conversation(github, [])
    assert sync(api, review)["changes"] == 1

    assert comment_states(inline_thread(api, review)) == [("", True), ("Because it is shorter", False)]
    assert api.call("GET", f"/reviews/{review}")["unsent_comments"] == 1


def test_comments_sent_after_github_was_read_are_not_removed(api: ApiClient, github: GitHubSandbox, monkeypatch: pytest.MonkeyPatch) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])
    review = start_review(api)
    read = GitHubAdapter.pull_request_conversation

    def read_before_the_import(adapter: GitHubAdapter, repository: str, number: int, cursor: str | None = None) -> Conversation:
        conversation = read(adapter, repository, number, cursor)
        return dataclasses.replace(conversation, fetched_at=conversation.fetched_at - timedelta(hours=1))

    monkeypatch.setattr(GitHubAdapter, "pull_request_conversation", read_before_the_import)
    set_conversation(github, [])

    assert sync(api, review)["changes"] == 0
    assert comment_states(inline_thread(api, review)) == [("Why sum?", False)]


def test_comments_of_another_pull_request_are_kept_after_linking_a_new_one(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))])
    review = start_review(api)
    seventh = github.fake_gh.state()["prs"][0]
    github.fake_gh.configure(prs=[seventh, {**seventh, "number": 8, "url": "https://github.com/acme/widgets/pull/8"}])
    api.call("PUT", f"/reviews/{review}/forge", body={"pr_number": 8})

    set_conversation(github, [])
    assert sync(api, review)["changes"] == 0

    assert comment_states(inline_thread(api, review)) == [("Why sum?", False)]
