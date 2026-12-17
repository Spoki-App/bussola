from typing import Any

import pytest

from tests.apiclient import ApiClient
from tests.forge.conftest import FIRST, GitHubSandbox
from tests.forge.test_conversation import start_review, sync


def set_approval(github: GitHubSandbox, decision: str | None, *opinions: str) -> None:
    reviews = {"nodes": [{"state": opinion} for opinion in opinions]}
    pull = {**github.fake_gh.state()["prs"][0], "reviewDecision": decision, "latestOpinionatedReviews": reviews}
    github.fake_gh.configure(prs=[pull])


def approval(api: ApiClient, review: int) -> Any:
    return api.call("GET", f"/reviews/{review}")["pull_request"]["approval"]


@pytest.mark.parametrize(
    ("decision", "opinions", "expected"),
    [
        ("APPROVED", ["APPROVED"], "approved"),
        ("CHANGES_REQUESTED", ["APPROVED", "CHANGES_REQUESTED"], "changes_requested"),
        ("REVIEW_REQUIRED", ["APPROVED"], None),
        (None, ["APPROVED"], "approved"),
        (None, ["APPROVED", "CHANGES_REQUESTED"], "changes_requested"),
        ("", ["DISMISSED"], None),
        (None, [], None),
    ],
)
def test_the_approval_is_the_decision_of_github_or_that_of_its_reviews_when_none_is_required(
    api: ApiClient, github: GitHubSandbox, decision: str | None, opinions: list[str], expected: str | None
) -> None:
    github.open_pull_request({"app.py": FIRST})
    set_approval(github, decision, *opinions)

    assert approval(api, start_review(api)) == expected


def test_the_approval_follows_github_at_each_sync(api: ApiClient, github: GitHubSandbox) -> None:
    github.open_pull_request({"app.py": FIRST})
    review = start_review(api)
    assert approval(api, review) is None

    set_approval(github, "CHANGES_REQUESTED")
    sync(api, review)
    assert approval(api, review) == "changes_requested"

    set_approval(github, "APPROVED")
    sync(api, review)
    assert approval(api, review) == "approved"

    set_approval(github, "REVIEW_REQUIRED")
    sync(api, review)
    assert approval(api, review) is None
