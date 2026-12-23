import subprocess
from collections.abc import Callable
from typing import Any, cast

import pytest

from bussola.forge import publish
from tests.apiclient import ApiClient, comment_on
from tests.forge.conftest import FakeGh
from tests.forge.test_publish import link, setup_review
from tests.forge.test_submit_review import submit
from tests.gitrepo import GitFixture

BAD_GATEWAY = "502 Bad Gateway"
EMPTY_REPLY = "unexpected end of JSON input"


def linked_review(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh, bodies: list[str] | None = None) -> int:
    review = setup_review(api, git_repo, fake_gh)
    link(api, review)
    for body in bodies or []:
        comment_on(api, review, "app.py::total", 2, body)
    return review


def created_reviews(fake_gh: FakeGh) -> list[dict[str, Any]]:
    reviews: list[dict[str, Any]] = fake_gh.state().get("reviews", [])
    return reviews


def unsent(api: ApiClient, review: int) -> int:
    count: int = api.call("GET", f"/reviews/{review}")["unsent_comments"]
    return count


def test_an_empty_error_reply_shows_the_status_and_says_the_review_was_not_created(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review(api, git_repo, fake_gh, ["One"])
    fake_gh.configure(lost_reply={"status": BAD_GATEWAY})

    error = submit(api, review, "APPROVE", "Looks good", expected=502)

    assert error["detail"] == "GitHub answered HTTP 502 with an empty or unreadable reply. The review is not on the pull request: send it again."
    assert unsent(api, review) == 1
    fake_gh.configure(lost_reply=None)
    assert submit(api, review, "APPROVE", "Looks good")["unsent_comments"] == 0
    assert len(created_reviews(fake_gh)) == 1


@pytest.mark.parametrize(
    "lost",
    [
        {"status": BAD_GATEWAY},
        {"status": "500 Internal Server Error", "message": "gh: Server Error (HTTP 500)"},
        {"status": None},
    ],
)
def test_a_review_created_behind_a_lost_reply_counts_as_sent(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh, lost: dict[str, Any]) -> None:
    review = linked_review(api, git_repo, fake_gh, ["One"])
    fake_gh.configure(lost_reply={**lost, "created": True})

    result = submit(api, review, "APPROVE", "Looks good\r\nShip it\n")

    created = created_reviews(fake_gh)
    assert len(created) == 1
    assert result["published"]["review_url"] == created[0]["html_url"]
    assert [outcome["status"] for outcome in result["published"]["outcomes"]] == ["published"]
    assert result["published"]["outcomes"][0]["url"] is not None
    assert result["unsent_comments"] == 0


def test_a_review_created_before_gh_times_out_counts_as_sent(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh, monkeypatch: pytest.MonkeyPatch) -> None:
    review = linked_review(api, git_repo, fake_gh, ["One"])
    real_run = cast(Callable[..., subprocess.CompletedProcess[bytes]], subprocess.run)

    def run(command: list[str], **options: Any) -> subprocess.CompletedProcess[bytes]:
        result = real_run(command, **options)
        if "POST" in command:
            raise subprocess.TimeoutExpired(command, 60)
        return result

    monkeypatch.setattr(subprocess, "run", run)

    assert submit(api, review, "APPROVE", "Looks good")["unsent_comments"] == 0
    assert len(created_reviews(fake_gh)) == 1


def test_an_older_identical_approval_is_not_taken_for_the_lost_one(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review(api, git_repo, fake_gh)
    submit(api, review, "APPROVE", "Looks good")
    submit(api, review, "REQUEST_CHANGES", "Wait")
    fake_gh.configure(lost_reply={"status": BAD_GATEWAY})

    error = submit(api, review, "APPROVE", "Looks good", expected=502)

    assert "The review is not on the pull request" in error["detail"]


def test_a_review_of_somebody_else_is_not_taken_for_the_lost_one(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review(api, git_repo, fake_gh)
    submit(api, review, "APPROVE", "Looks good")
    others = [{**item, "user": {"login": "carol"}} for item in created_reviews(fake_gh)]
    fake_gh.configure(reviews=others, lost_reply={"status": BAD_GATEWAY})

    error = submit(api, review, "APPROVE", "Looks good", expected=502)

    assert "The review is not on the pull request" in error["detail"]


@pytest.mark.parametrize("created", [False, True])
def test_a_lost_part_of_a_review_is_matched_by_its_comments(
    api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh, monkeypatch: pytest.MonkeyPatch, created: bool
) -> None:
    monkeypatch.setattr(publish, "INLINE_COMMENTS_PER_REVIEW", 1)
    review = linked_review(api, git_repo, fake_gh, ["One", "Two", "Three"])
    fake_gh.configure(lost_reply={"status": BAD_GATEWAY, "created": created, "comment": "Two"})

    result = submit(api, review, "APPROVE", "Looks good")

    statuses = [outcome["status"] for outcome in result["published"]["outcomes"]]
    assert statuses.count("failed") == (0 if created else 1)
    assert result["unsent_comments"] == (0 if created else 1)
    assert len(created_reviews(fake_gh)) == (3 if created else 2)


def test_when_the_reviews_cannot_be_read_the_error_asks_to_check_the_pull_request(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review(api, git_repo, fake_gh)
    fake_gh.configure(lost_reply={"status": BAD_GATEWAY}, reviews_unavailable=True)

    error = submit(api, review, "APPROVE", "Looks good", expected=502)

    assert error["detail"].startswith("GitHub answered HTTP 502 with an empty or unreadable reply. ")
    assert error["detail"].endswith("could not check if the review was created: look at the pull request before sending it again.")


def test_a_refused_review_shows_the_reason_without_looking_for_it(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review(api, git_repo, fake_gh)
    fake_gh.configure(lost_reply={"status": "422 Unprocessable Entity", "message": "gh: Review cannot be requested (HTTP 422)"})
    fake_gh.clear_log()

    error = submit(api, review, "APPROVE", "Looks good", expected=502)

    assert error["detail"] == "gh: Review cannot be requested (HTTP 422)"
    assert [call for call in fake_gh.calls() if "--slurp" in call["args"] and call["args"][-1].endswith("/reviews")] == []


def test_an_empty_reply_to_a_read_is_explained(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review(api, git_repo, fake_gh)
    fake_gh.configure(pull_view_error=EMPTY_REPLY)

    error = submit(api, review, "APPROVE", "Looks good", expected=502)

    assert error["detail"] == "GitHub sent an empty or unreadable reply."
    assert created_reviews(fake_gh) == []


def test_a_review_accepted_with_an_empty_body_counts_as_sent(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = linked_review(api, git_repo, fake_gh, ["One"])
    fake_gh.configure(lost_reply={"status": "200 OK", "created": True, "message": None})

    assert submit(api, review, "APPROVE", "Looks good")["unsent_comments"] == 0
    assert len(created_reviews(fake_gh)) == 1
