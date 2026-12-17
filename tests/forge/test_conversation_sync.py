from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from bussola.forge import github_conversation
from bussola.forge.base import NoteSource
from bussola.forge.github import GitHubAdapter
from bussola.forge.github_conversation import Watermark
from tests.apiclient import ApiClient, Json
from tests.forge.conftest import FIRST, FakeGh, GitHubSandbox
from tests.forge.test_conversation import (
    GITHUB_TIME,
    comment_states,
    edited,
    note,
    review_scope_bodies,
    review_thread,
    set_conversation,
    start_review,
    sync,
    threads,
)

LONG_THREAD = "PRRT_30000"


def many(first_id: int, count: int, text: str, login: str = "bob") -> list[dict[str, Any]]:
    return [note(first_id + index, login, f"{text} {index}") for index in range(count)]


def large_conversation() -> dict[str, list[dict[str, Any]]]:
    line_threads = [review_thread(2, *many(30_000, 150, "Reply"))] + [review_thread(2, note(40_000 + index, "bob", f"Thread {index}")) for index in range(130)]
    return {"comments": many(10_000, 150, "Talk"), "reviews": many(20_000, 120, "Summary", "carol"), "reviewThreads": line_threads}


def start_large_review(api: ApiClient, github: GitHubSandbox) -> tuple[int, dict[str, list[dict[str, Any]]]]:
    github.open_pull_request({"app.py": FIRST})
    conversation = large_conversation()
    github.fake_gh.configure(conversation=conversation, viewer="alice-gh")
    review = start_review(api)
    github.fake_gh.configure(served=[], batches=[])
    github.fake_gh.clear_log()
    return review, conversation


def update(github: GitHubSandbox, conversation: dict[str, list[dict[str, Any]]]) -> None:
    github.fake_gh.configure(conversation=conversation)


def graphql_calls(fake_gh: FakeGh, operation: str) -> list[list[str]]:
    return [call["args"] for call in fake_gh.calls() if any(arg.startswith(f"query=\nquery {operation}(") for arg in call["args"])]


def rest_calls(fake_gh: FakeGh) -> list[str]:
    return [call["args"][-1] for call in fake_gh.calls() if call["args"][0] == "api" and call["args"][-1].startswith("repos/")]


def variables(args: list[str]) -> dict[str, str]:
    return dict(arg.split("=", 1) for arg in args if "=" in arg and not arg.startswith("query="))


def line_threads(api: ApiClient, review: int) -> list[Json]:
    return [thread for thread in threads(api, review) if thread["scope"] == "unit"]


def deleted_comments(api: ApiClient, review: int) -> list[str]:
    return [comment["id"] for thread in threads(api, review) for comment in thread["comments"] if comment["deleted"]]


def long_thread(api: ApiClient, review: int) -> Json:
    return max(line_threads(api, review), key=lambda thread: len(thread["comments"]))


def test_the_first_sync_imports_every_page_of_a_large_pull_request(api: ApiClient, github: GitHubSandbox) -> None:
    review, _ = start_large_review(api, github)

    assert len(review_scope_bodies(api, review)) == 270
    assert {f"Talk {index}" for index in range(150)} | {f"Summary {index}" for index in range(120)} == set(review_scope_bodies(api, review))
    assert len(line_threads(api, review)) == 131
    assert [comment["body"] for comment in long_thread(api, review)["comments"]] == [f"Reply {index}" for index in range(150)]
    assert deleted_comments(api, review) == []


def test_the_first_sync_follows_every_page_github_returns(github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    github.fake_gh.configure(conversation=large_conversation())

    conversation = GitHubAdapter().pull_request_conversation("acme/widgets", 7)

    operations = [call["args"] for call in github.fake_gh.calls()]
    assert len(operations) == 5
    assert graphql_calls(github.fake_gh, "ConversationComments")[0][2:4] == ["--paginate", "--slurp"]
    assert variables(graphql_calls(github.fake_gh, "ConversationComments")[0])["endCursor"] == "cursor:10099"
    assert variables(graphql_calls(github.fake_gh, "ConversationReviews")[0])["endCursor"] == "cursor:20099"
    assert variables(graphql_calls(github.fake_gh, "ConversationThreads")[0])["endCursor"] == "cursor:99"
    assert variables(graphql_calls(github.fake_gh, "ThreadComments")[0]) == {"thread": LONG_THREAD, "endCursor": "cursor:30099"}
    assert len(conversation.notes) == 270
    assert len(conversation.threads) == 131
    assert conversation.partial == frozenset()
    assert conversation.edits == []


def test_a_later_sync_reads_only_what_came_after_the_last_one(api: ApiClient, github: GitHubSandbox) -> None:
    review, conversation = start_large_review(api, github)
    conversation["comments"].append(note(10_150, "bob", "New talk"))
    conversation["reviews"].append(note(20_120, "carol", "New summary"))
    conversation["reviewThreads"][0]["comments"]["nodes"].append(note(30_150, "bob", "New reply"))
    conversation["reviewThreads"].append(review_thread(2, note(50_000, "bob", "New thread")))
    update(github, conversation)

    assert sync(api, review)["changes"] == 4

    state = github.fake_gh.state()
    assert sorted(state["served"]) == [10_150, 20_120, 30_150, 50_000]
    assert state["batches"] == [[LONG_THREAD, "PRRT_50000"]]
    head = variables(graphql_calls(github.fake_gh, "Conversation")[0])
    assert (head["comments"], head["reviews"]) == ("cursor:10149", "cursor:20119")
    assert graphql_calls(github.fake_gh, "ConversationComments") == []
    assert graphql_calls(github.fake_gh, "ConversationReviews") == []
    assert len(graphql_calls(github.fake_gh, "ConversationThreadSummaries")) == 1
    assert "New talk" in review_scope_bodies(api, review)
    assert "New summary" in review_scope_bodies(api, review)
    assert long_thread(api, review)["comments"][-1]["body"] == "New reply"
    assert len(line_threads(api, review)) == 132
    assert deleted_comments(api, review) == []


def test_more_than_a_page_of_new_items_since_the_last_sync_is_read_in_full(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    conversation: dict[str, list[dict[str, Any]]] = {
        "comments": [note(10_000, "bob", "Talk")],
        "reviews": [],
        "reviewThreads": [review_thread(2, note(30_000, "bob", "Root"))],
    }
    github.fake_gh.configure(conversation=conversation, viewer="alice-gh")
    review = start_review(api)
    github.fake_gh.configure(served=[])
    github.fake_gh.clear_log()
    conversation["comments"] += many(10_001, 130, "Later talk")
    conversation["reviewThreads"][0]["comments"]["nodes"] += many(30_001, 120, "Later reply")
    update(github, conversation)

    assert sync(api, review)["changes"] == 250

    assert sorted(github.fake_gh.state()["served"]) == list(range(10_001, 10_131)) + list(range(30_001, 30_121))
    assert variables(graphql_calls(github.fake_gh, "ConversationComments")[0])["endCursor"] == "cursor:10100"
    assert variables(graphql_calls(github.fake_gh, "ThreadComments")[0])["endCursor"] == "cursor:30100"
    assert len(review_scope_bodies(api, review)) == 131
    assert len(long_thread(api, review)["comments"]) == 121


def test_comments_edited_on_github_are_followed_without_reading_the_others_again(api: ApiClient, github: GitHubSandbox) -> None:
    review, conversation = start_large_review(api, github)
    conversation["comments"][5] = edited(conversation["comments"][5], "Talk 5, edited")
    replies = conversation["reviewThreads"][0]["comments"]["nodes"]
    replies[10] = edited(replies[10], "Reply 10, edited")
    update(github, conversation)
    before = datetime.now(UTC)

    assert sync(api, review)["changes"] == 2

    assert github.fake_gh.state()["served"] == []
    assert "Talk 5, edited" in review_scope_bodies(api, review)
    assert long_thread(api, review)["comments"][10]["body"] == "Reply 10, edited"
    edits = rest_calls(github.fake_gh)
    assert [endpoint.split("?")[0] for endpoint in edits] == ["repos/acme/widgets/issues/7/comments", "repos/acme/widgets/pulls/7/comments"]
    since = datetime.strptime(edits[0].split("since=")[1].split("&")[0], GITHUB_TIME).replace(tzinfo=UTC)
    assert before - timedelta(minutes=6) < since < before - timedelta(minutes=4)


def test_a_resolution_on_github_is_followed_without_reading_comments(api: ApiClient, github: GitHubSandbox) -> None:
    review, conversation = start_large_review(api, github)
    conversation["reviewThreads"][120]["isResolved"] = True
    update(github, conversation)

    assert sync(api, review)["changes"] == 1

    resolved = [thread for thread in line_threads(api, review) if thread["status"] == "resolved"]
    assert [thread["comments"][0]["body"] for thread in resolved] == ["Thread 119"]
    assert github.fake_gh.state()["served"] == []
    assert github.fake_gh.state()["batches"] == []

    conversation["reviewThreads"][120]["isResolved"] = False
    update(github, conversation)
    assert sync(api, review)["changes"] == 1
    assert all(thread["status"] == "open" for thread in line_threads(api, review))


def test_a_comment_deleted_on_github_is_found_by_reading_only_its_list_again(api: ApiClient, github: GitHubSandbox) -> None:
    review, conversation = start_large_review(api, github)
    del conversation["comments"][3]
    update(github, conversation)

    assert sync(api, review)["changes"] == 1

    assert "Talk 3" not in review_scope_bodies(api, review)
    assert len(review_scope_bodies(api, review)) == 269
    assert sorted(github.fake_gh.state()["served"]) == [item["databaseId"] for item in conversation["comments"]]
    assert variables(graphql_calls(github.fake_gh, "ConversationComments")[0]).get("endCursor") is None


def test_a_reply_deleted_on_github_is_removed_and_nothing_else_is(api: ApiClient, github: GitHubSandbox) -> None:
    review, conversation = start_large_review(api, github)
    del conversation["reviewThreads"][0]["comments"]["nodes"][7]
    del conversation["reviewThreads"][125]
    update(github, conversation)

    assert sync(api, review)["changes"] == 2

    assert comment_states(long_thread(api, review))[7] == ("", True)
    assert len(deleted_comments(api, review)) == 1
    assert len(line_threads(api, review)) == 130
    assert len(review_scope_bodies(api, review)) == 270


def test_a_review_submitted_late_by_someone_else_is_found_before_the_last_position(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    late_reply = {**note(502, "dave", "Late reply"), "hidden": True}
    conversation = {
        "comments": [],
        "reviews": [{**note(20_000, "dave", "Late summary"), "hidden": True}, note(20_001, "carol", "Early summary")],
        "reviewThreads": [review_thread(2, note(501, "bob", "Why sum?"), late_reply, note(503, "carol", "Agreed"))],
    }
    github.fake_gh.configure(conversation=conversation, viewer="alice-gh")
    review = start_review(api)
    assert review_scope_bodies(api, review) == ["Early summary"]

    conversation["reviews"][0].pop("hidden")
    late_reply.pop("hidden")
    update(github, conversation)
    assert sync(api, review)["changes"] == 2

    assert review_scope_bodies(api, review) == ["Early summary", "Late summary"]
    assert [comment["body"] for comment in line_threads(api, review)[0]["comments"]] == ["Why sum?", "Agreed", "Late reply"]
    assert deleted_comments(api, review) == []


def test_my_pending_review_is_read_again_until_it_is_submitted(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    pending = {**note(20_000, "alice-gh", "Draft summary"), "state": "PENDING", "submittedAt": None}
    conversation = {"comments": [], "reviews": [pending, note(20_001, "carol", "Done")], "reviewThreads": []}
    github.fake_gh.configure(conversation=conversation, viewer="alice-gh")
    review = start_review(api)
    github.fake_gh.clear_log()

    conversation["reviews"][0] = {**pending, "state": "COMMENTED", "body": "Final summary", "submittedAt": "2026-10-29T10:00:00Z"}
    update(github, conversation)
    assert sync(api, review)["changes"] == 1

    assert "reviews" not in variables(graphql_calls(github.fake_gh, "Conversation")[0])
    assert review_scope_bodies(api, review) == ["Done", "Final summary"]


def test_review_summaries_edited_on_github_are_followed_by_the_hourly_full_sync(api: ApiClient, github: GitHubSandbox, monkeypatch: pytest.MonkeyPatch) -> None:
    github.open_pull_request({"app.py": FIRST})
    conversation = {"comments": [], "reviews": [note(20_000, "carol", "Looks good")], "reviewThreads": [review_thread(2, note(501, "bob", "Why sum?"))]}
    github.fake_gh.configure(conversation=conversation, viewer="alice-gh")
    review = start_review(api)
    conversation["reviews"][0] = edited(conversation["reviews"][0], "Looks good, ship it")
    update(github, conversation)

    assert sync(api, review)["changes"] == 0
    assert review_scope_bodies(api, review) == ["Looks good"]

    monkeypatch.setattr(github_conversation, "FULL_SYNC_INTERVAL", timedelta(0))
    github.fake_gh.clear_log()
    assert sync(api, review)["changes"] == 1

    assert review_scope_bodies(api, review) == ["Looks good, ship it"]
    assert "comments(first: 100)" in graphql_calls(github.fake_gh, "Conversation")[0][3]
    assert rest_calls(github.fake_gh) == []


def test_sending_a_comment_makes_the_next_sync_a_full_one(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [review_thread(2, note(501, "bob", "Why sum?"))], [note(900, "bob", "Nice PR")])
    review = start_review(api)
    sync(api, review)
    assert "comments" in variables(graphql_calls(github.fake_gh, "Conversation")[-1])

    api.call("POST", f"/threads/{line_threads(api, review)[0]['id']}/comments", 201, {"body": "Because it is shorter"})
    api.call("POST", f"/reviews/{review}/sync")
    github.fake_gh.clear_log()
    sync(api, review)

    assert "comments" not in variables(graphql_calls(github.fake_gh, "Conversation")[0])


def test_linking_another_pull_request_starts_its_sync_from_the_beginning(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_conversation(github, [], [note(900, "bob", "Nice PR")])
    review = start_review(api)
    seventh = github.fake_gh.state()["prs"][0]
    github.fake_gh.configure(prs=[seventh, {**seventh, "number": 8, "url": "https://github.com/acme/widgets/pull/8"}])
    api.call("PUT", f"/reviews/{review}/forge", body={"pr_number": 8})
    github.fake_gh.clear_log()

    sync(api, review)

    assert "comments" not in variables(graphql_calls(github.fake_gh, "Conversation")[0])
    assert variables(graphql_calls(github.fake_gh, "Conversation")[0])["number"] == "8"


def test_a_later_read_reports_which_lists_it_did_not_read_in_full(github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    conversation = large_conversation()
    github.fake_gh.configure(conversation=conversation)
    adapter = GitHubAdapter()
    first = adapter.pull_request_conversation("acme/widgets", 7)

    conversation["comments"].append(note(10_150, "bob", "New talk"))
    github.fake_gh.configure(conversation=conversation)
    later = adapter.pull_request_conversation("acme/widgets", 7, first.cursor)

    assert [note.body for note in later.notes] == ["New talk"]
    assert later.partial == frozenset(NoteSource)
    assert all(thread.comments == [] for thread in later.threads)
    assert later.threads[0].root_id == "30000"

    del conversation["comments"][0]
    github.fake_gh.configure(conversation=conversation)
    after_deletion = adapter.pull_request_conversation("acme/widgets", 7, later.cursor)
    assert after_deletion.partial == frozenset({NoteSource.REVIEWS, NoteSource.THREADS})
    assert len(after_deletion.notes) == 150


NAIVE = '{"version": 1, "comments": [null, 0], "reviews": [null, 0], "threads": {}, "read_at": "2026-12-17T10:00:00", "full_at": "2026-12-17T10:00:00"}'


@pytest.mark.parametrize("stored", [None, "", "not json", '{"version": 0}', '{"version": 1, "comments": [null, 0]}', NAIVE])
def test_a_missing_or_unreadable_watermark_means_a_full_read(stored: str | None) -> None:
    assert Watermark.load(stored) is None


def test_a_watermark_survives_being_stored() -> None:
    now = datetime(2026, 12, 17, 10, tzinfo=UTC)
    position = github_conversation.Position("cursor:5", 6)
    watermark = Watermark(position, github_conversation.Position(), {"PRRT_1": position}, now, now - timedelta(minutes=30))

    assert Watermark.load(watermark.dump()) == watermark


def open_pull_with_threads(github: GitHubSandbox, count: int, resolved: int) -> None:
    github.open_pull_request({"app.py": FIRST})
    pull = github.fake_gh.state()["prs"][0]
    nodes = [{"isResolved": index < resolved, "comments": {"totalCount": 2}} for index in range(count)]
    github.fake_gh.configure(prs=[{**pull, "reviewThreads": {"nodes": nodes}}])


def test_open_pull_requests_count_every_unresolved_thread(api: ApiClient, github: GitHubSandbox) -> None:
    open_pull_with_threads(github, 130, 5)
    repo = api.call("POST", "/repos", 201, {"path": str(api.git.root)})["id"]
    github.fake_gh.clear_log()

    pull = api.call("GET", f"/repos/{repo}/pulls")["pulls"][0]["pull"]

    assert (pull["unresolved_threads"], pull["comment_count"]) == (125, 2 + 260)
    assert variables(graphql_calls(github.fake_gh, "OpenPullThreads")[0])["endCursor"] == "cursor:99"


def test_open_pull_requests_with_few_threads_take_one_call(api: ApiClient, github: GitHubSandbox) -> None:
    open_pull_with_threads(github, 100, 0)
    repo = api.call("POST", "/repos", 201, {"path": str(api.git.root)})["id"]
    github.fake_gh.clear_log()

    assert api.call("GET", f"/repos/{repo}/pulls")["pulls"][0]["pull"]["unresolved_threads"] == 100
    assert graphql_calls(github.fake_gh, "OpenPullThreads") == []
