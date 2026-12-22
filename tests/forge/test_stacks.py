from typing import Any

from tests.apiclient import ApiClient, Json
from tests.forge.conftest import FIRST, GitHubSandbox

STACK_ERROR = "GraphQL: Something went wrong while executing your query. (HTTP 502)"


def stacked_pull(github: GitHubSandbox, number: int, state: str = "OPEN") -> dict[str, Any]:
    head = github.contributor.commit({"app.py": FIRST.replace("sum(items)", f"sum(items) + {number}")}, f"part {number}")
    github.contributor.git("push", "-q", "--force", "origin", f"HEAD:refs/pull/{number}/head", f"HEAD:refs/heads/part-{number}")
    return {
        "number": number,
        "title": f"Part {number}",
        "url": f"https://github.com/acme/widgets/pull/{number}",
        "headRefOid": head,
        "headRefName": f"part-{number}",
        "baseRefName": "main" if number == 7 else f"part-{number - 1}",
        "author": {"login": "bob"},
        "state": state,
    }


def open_stack(api: ApiClient, github: GitHubSandbox, states: dict[int, str]) -> tuple[int, int]:
    github.fake_gh.configure(prs=[stacked_pull(github, number, state) for number, state in states.items()], stacks=[{"number": 3, "pulls": list(states)}])
    repo = api.call("POST", "/repos", 201, {"path": str(api.git.root)})["id"]
    return repo, api.call("POST", f"/repos/{repo}/pulls/8/review", 201)["id"]


def stack_of(api: ApiClient, review: int, expected: int = 200) -> Json:
    return api.call("GET", f"/reviews/{review}/forge/stack", expected)


def rows(stack: Json) -> list[tuple[int, int, str, int | None]]:
    return [(pull["number"], pull["position"], pull["title"], pull["review_id"]) for pull in stack["pulls"]]


def test_lists_the_stack_from_the_bottom_with_the_reviews_already_open(api: ApiClient, github: GitHubSandbox) -> None:
    _, review = open_stack(api, github, {7: "OPEN", 8: "OPEN", 9: "OPEN"})

    stack = stack_of(api, review)

    assert (stack["number"], stack["repository"]) == (3, "acme/widgets")
    assert rows(stack) == [(7, 1, "Part 7", None), (8, 2, "Part 8", review), (9, 3, "Part 9", None)]
    assert stack["pulls"][0]["url"] == "https://github.com/acme/widgets/pull/7"


def test_leaves_merged_and_closed_pull_requests_out_of_the_count(api: ApiClient, github: GitHubSandbox) -> None:
    repo, review = open_stack(api, github, {7: "MERGED", 8: "OPEN", 9: "OPEN", 10: "CLOSED", 11: "OPEN"})
    top = api.call("POST", f"/repos/{repo}/pulls/11/review", 201)["id"]

    assert rows(stack_of(api, review)) == [(8, 1, "Part 8", review), (9, 2, "Part 9", None), (11, 3, "Part 11", top)]


def test_follows_changes_of_the_stack(api: ApiClient, github: GitHubSandbox) -> None:
    _, review = open_stack(api, github, {7: "OPEN", 8: "OPEN"})
    github.fake_gh.configure(prs=[*github.fake_gh.state()["prs"], stacked_pull(github, 9)], stacks=[{"number": 3, "pulls": [7, 8, 9]}])

    assert [number for number, *_ in rows(stack_of(api, review))] == [7, 8, 9]

    github.fake_gh.configure(stacks=[{"number": 3, "pulls": [8, 9]}])

    assert [(number, position) for number, position, *_ in rows(stack_of(api, review))] == [(8, 1), (9, 2)]


def test_a_pull_request_outside_a_stack_has_none(api: ApiClient, github: GitHubSandbox) -> None:
    _, review = open_stack(api, github, {7: "OPEN", 8: "OPEN"})
    github.fake_gh.configure(stacks=[])

    assert stack_of(api, review) is None


def test_a_review_without_a_pull_request_has_no_stack(api: ApiClient, github: GitHubSandbox) -> None:
    github.local.branch("feature")
    github.local.commit({"app.py": FIRST})

    assert stack_of(api, api.start_review()) is None
    assert not [call for call in github.fake_gh.calls() if any("PullStack" in arg for arg in call["args"])]


def test_github_without_stacks_means_no_stack(api: ApiClient, github: GitHubSandbox) -> None:
    _, review = open_stack(api, github, {7: "OPEN", 8: "OPEN"})
    github.fake_gh.configure(stack_error="GraphQL: Field 'stack' doesn't exist on type 'PullRequest' (repository.pullRequest.stack)")

    assert stack_of(api, review) is None


def test_other_errors_are_reported(api: ApiClient, github: GitHubSandbox) -> None:
    _, review = open_stack(api, github, {7: "OPEN", 8: "OPEN"})
    github.fake_gh.configure(stack_error=STACK_ERROR)

    assert STACK_ERROR in stack_of(api, review, 502)["detail"]
