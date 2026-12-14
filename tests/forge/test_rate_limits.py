from typing import Any

import pytest

from bussola.forge import publish
from bussola.forge.rate_limits import Response, is_rate_limited, parse_response, retry_delay
from tests.apiclient import ApiClient, Json, comment_on
from tests.forge.conftest import FakeGh
from tests.forge.test_publish import link, setup_review
from tests.forge.test_submit_review import submit
from tests.gitrepo import GitFixture

BODIES = ["One", "Two", "Three", "Four", "Five"]
LIMITED = "GitHub is limiting how fast comments can be created"


@pytest.fixture
def small_batches(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(publish, "INLINE_COMMENTS_PER_REVIEW", 2)


def linked_review_with_comments(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh, bodies: list[str]) -> int:
    review = setup_review(api, git_repo, fake_gh)
    link(api, review)
    for body in bodies:
        comment_on(api, review, "app.py::total", 2, body)
    return review


def refuse_writes(fake_gh: FakeGh, allow: int = 0, refuse: int = 99, headers: dict[str, str] | None = None) -> None:
    fake_gh.configure(rate_limit={"allow": allow, "refuse": refuse, "headers": headers or {}})


def created_review_comments(fake_gh: FakeGh) -> list[str]:
    reviews: dict[str, list[dict[str, Any]]] = fake_gh.state()["review_comments"]
    return [comment["body"] for comments in reviews.values() for comment in comments]


def unsent(api: ApiClient, review: int) -> int:
    count: int = api.call("GET", f"/reviews/{review}")["unsent_comments"]
    return count


def published(result: Json) -> list[str]:
    return [outcome["status"] for outcome in result["outcomes"]]


@pytest.mark.usefixtures("small_batches")
def test_many_inline_comments_go_out_in_paced_batches_with_the_verdict_last(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, BODIES)
    api.call("POST", f"/reviews/{review}/threads", 201, {"scope": "review", "body": "Overall fine"})

    result = submit(api, review, "APPROVE", "Looks good")

    posts = [post["input"] for post in fake_gh.api_posts("/reviews")]
    assert [(post["event"], post["body"], len(post["comments"])) for post in posts] == [
        ("COMMENT", "", 2),
        ("COMMENT", "", 2),
        ("APPROVE", "Looks good\n\n---\n\nOverall fine", 1),
    ]
    assert fake_gh.clock.sleeps == [2.0, 2.0]
    assert published(result["published"]) == ["published"] * 6
    assert result["published"]["stopped"] is None
    assert result["unsent_comments"] == 0


def test_a_secondary_rate_limit_is_retried_after_the_time_github_asks_for(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, ["One"])
    refuse_writes(fake_gh, refuse=1, headers={"Retry-After": "7"})

    result = submit(api, review, "COMMENT")

    assert fake_gh.clock.sleeps == [7.0]
    assert len(fake_gh.api_posts("/reviews")) == 2
    assert created_review_comments(fake_gh) == ["One"]
    assert result["unsent_comments"] == 0


@pytest.mark.usefixtures("small_batches")
def test_random_jitter_only_lengthens_the_pacing_and_retry_waits(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, ["One", "Two", "Three"])
    refuse_writes(fake_gh, allow=1, refuse=1, headers={"Retry-After": "8"})
    fake_gh.clock.jitter = 1.0

    result = submit(api, review, "COMMENT")

    assert fake_gh.clock.sleeps == [2.5, 10.0]
    assert result["unsent_comments"] == 0


def test_without_a_hint_from_github_the_wait_doubles_between_retries(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, ["One"])
    refuse_writes(fake_gh, refuse=2)

    result = submit(api, review, "COMMENT")

    assert fake_gh.clock.sleeps == [20.0, 40.0]
    assert result["unsent_comments"] == 0


def test_a_review_refused_before_anything_was_sent_keeps_every_comment_queued(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, ["One"])
    refuse_writes(fake_gh)

    error = submit(api, review, "REQUEST_CHANGES", "Please fix", expected=502)

    assert LIMITED in error["detail"]
    assert "about 2 minutes" in error["detail"]
    assert fake_gh.state()["refused_writes"] == ["POST"] * 3
    assert created_review_comments(fake_gh) == []
    assert unsent(api, review) == 1


def test_an_immediate_retry_after_a_rate_limit_does_not_call_github(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, ["One"])
    refuse_writes(fake_gh, headers={"Retry-After": "600"})
    submit(api, review, "COMMENT", expected=502)
    fake_gh.clear_log()

    error = submit(api, review, "COMMENT", expected=502)

    assert "about 10 minutes" in error["detail"]
    assert fake_gh.api_posts("/reviews") == []
    fake_gh.clock.now += 600
    fake_gh.configure(rate_limit=None)
    assert submit(api, review, "COMMENT")["unsent_comments"] == 0


@pytest.mark.usefixtures("small_batches")
def test_a_partly_sent_review_keeps_the_rest_queued_and_sends_each_comment_once(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, BODIES)
    refuse_writes(fake_gh, allow=1)

    partial = submit(api, review, "REQUEST_CHANGES", "Please fix")

    assert published(partial["published"]) == ["published", "published"]
    assert LIMITED in partial["published"]["stopped"]
    assert partial["unsent_comments"] == 3
    assert unsent(api, review) == 3
    assert created_review_comments(fake_gh) == ["One", "Two"]

    fake_gh.clock.now += 3600
    fake_gh.configure(rate_limit=None)
    fake_gh.clear_log()
    finished = submit(api, review, "REQUEST_CHANGES", "Please fix")

    posts = [post["input"] for post in fake_gh.api_posts("/reviews")]
    assert [(post["event"], post["body"]) for post in posts] == [("COMMENT", ""), ("REQUEST_CHANGES", "Please fix")]
    assert sorted(created_review_comments(fake_gh)) == sorted(BODIES)
    assert finished["published"]["stopped"] is None
    assert finished["unsent_comments"] == 0


@pytest.mark.usefixtures("small_batches")
def test_a_refused_part_fails_its_comments_and_the_rest_of_the_review_still_goes_out(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, BODIES)
    fake_gh.configure(refused_comments=["Three"])

    result = submit(api, review, "REQUEST_CHANGES", "Please fix")

    statuses = [outcome["status"] for outcome in result["published"]["outcomes"]]
    assert statuses == ["published", "published", "failed", "failed", "published"]
    assert "422" in result["published"]["outcomes"][2]["detail"]
    assert result["published"]["stopped"] is None
    assert fake_gh.api_posts("/reviews")[-1]["input"]["event"] == "REQUEST_CHANGES"
    assert created_review_comments(fake_gh) == ["One", "Two", "Five"]
    assert result["unsent_comments"] == 2


@pytest.mark.usefixtures("small_batches")
def test_a_refused_last_part_shows_the_error_and_keeps_only_its_comments_unsent(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, BODIES)
    fake_gh.configure(refused_comments=["Five"])

    error = submit(api, review, "APPROVE", expected=502)

    assert "422" in error["detail"]
    assert created_review_comments(fake_gh) == ["One", "Two", "Three", "Four"]
    assert unsent(api, review) == 1


@pytest.mark.usefixtures("small_batches")
def test_a_sync_reports_only_the_comments_of_a_refused_last_part_as_failed(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, BODIES)
    fake_gh.configure(refused_comments=["Five"])

    result = api.call("POST", f"/reviews/{review}/sync")

    statuses = [outcome["status"] for outcome in result["published"]["outcomes"]]
    assert statuses == ["published"] * 4 + ["failed"]
    assert result["published"]["stopped"] is None
    assert result["unsent_comments"] == 1


def test_a_rate_limited_sync_sends_what_it_can_and_the_next_sync_sends_the_rest(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    link(api, review)
    for body in ["Split", "Rename", "Document"]:
        api.call("POST", f"/reviews/{review}/threads", 201, {"scope": "file", "path": "app.py", "body": body})
    refuse_writes(fake_gh, allow=1)

    first = api.call("POST", f"/reviews/{review}/sync")

    assert published(first["published"]) == ["published"]
    assert LIMITED in first["published"]["stopped"]
    assert first["publish_error"] is None
    assert first["unsent_comments"] == 2

    fake_gh.clock.now += 3600
    fake_gh.configure(rate_limit=None)
    second = api.call("POST", f"/reviews/{review}/sync")

    sent = [post["input"]["body"] for post in fake_gh.api_posts("/pulls/7/comments") if post["input"].get("subject_type") == "file"]
    assert sorted(set(sent)) == ["Document", "Rename", "Split"]
    assert published(second["published"]) == ["published", "published"]
    assert second["unsent_comments"] == 0


def test_comments_of_a_created_review_are_not_sent_twice_when_listing_them_fails(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review_with_comments(api, git_repo, fake_gh, ["One"])
    fake_gh.configure(fail_on=["/reviews/"])

    result = submit(api, review, "COMMENT")
    fake_gh.configure(fail_on=[])
    submit(api, review, "COMMENT", "Anything else?")

    assert published(result["published"]) == ["published"]
    assert created_review_comments(fake_gh) == ["One"]


def test_gh_output_with_headers_is_split_into_status_headers_and_body() -> None:
    output = b'HTTP/2.0 403 Forbidden\nRetry-After: 30\r\nX-Ratelimit-Remaining: 12\r\n\r\n{"message": "secondary rate limit"}'

    response = parse_response(output)

    assert response == Response(403, {"retry-after": "30", "x-ratelimit-remaining": "12"}, b'{"message": "secondary rate limit"}')
    assert is_rate_limited(response, "")


@pytest.mark.parametrize(
    ("response", "message", "expected"),
    [
        (Response(429, {}, b""), "", True),
        (Response(403, {"x-ratelimit-remaining": "0"}, b""), "", True),
        (Response(403, {}, b""), "gh: You have exceeded a secondary rate limit (HTTP 403)", True),
        (Response(403, {}, b'{"message": "Resource not accessible by integration"}'), "", False),
        (Response(422, {}, b""), "rate limit", False),
    ],
)
def test_only_rate_limit_answers_are_retried(response: Response, message: str, expected: bool) -> None:
    assert is_rate_limited(response, message) is expected


def test_the_status_comes_from_the_error_message_when_gh_prints_no_headers() -> None:
    assert parse_response(b"", "gh: Too Many Requests (HTTP 429)").status == 429


@pytest.mark.parametrize(
    ("headers", "attempt", "expected"),
    [
        ({"retry-after": "12"}, 0, 12.0),
        ({"x-ratelimit-remaining": "0", "x-ratelimit-reset": "1030"}, 0, 31.0),
        ({"x-ratelimit-remaining": "5", "x-ratelimit-reset": "1030"}, 1, 40.0),
        ({}, 0, 20.0),
    ],
)
def test_retry_delay_follows_the_headers_of_github_then_doubles(headers: dict[str, str], attempt: int, expected: float) -> None:
    assert retry_delay(headers, attempt, now=1000.0) == expected
