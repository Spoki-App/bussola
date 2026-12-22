from typing import Any

from tests.apiclient import ApiClient, Json
from tests.forge.conftest import FakeGh
from tests.forge.test_viewed import point_pull_request_at, setup_review
from tests.gitrepo import GitFixture


def merge_options(api: ApiClient, review: int) -> Json:
    return api.call("GET", f"/reviews/{review}/forge/merge")


def merge(api: ApiClient, review: int, expected: int = 200, **body: Any) -> Json:
    head = merge_options(api, review)["head_sha"]
    return api.call("POST", f"/reviews/{review}/forge/merge", expected, {"method": "squash", "head_sha": head, **body})


def pull_head(fake_gh: FakeGh) -> str:
    return fake_gh.state()["prs"][0]["headRefOid"]


def deleted_branches(fake_gh: FakeGh) -> list[str]:
    return fake_gh.state().get("deleted_branches", [])


def async_merge_calls(fake_gh: FakeGh) -> list[list[str]]:
    return [call["args"] for call in fake_gh.calls() if any("merge-async" in arg for arg in call["args"])]


def stack(fake_gh: FakeGh, submit: str = "pending", polls: list[str] | None = None) -> None:
    fake_gh.configure(stacked=True, async_merge=submit, async_merge_statuses=polls or [])


def pull_state(api: ApiClient, review: int) -> str:
    return api.call("GET", f"/reviews/{review}")["pull_request"]["state"]


def test_offers_only_the_methods_the_repository_allows(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    fake_gh.configure(merge_settings={"mergeCommitAllowed": False, "viewerDefaultMergeMethod": "REBASE"})

    options = merge_options(api, review)

    assert (options["methods"], options["default_method"]) == (["squash", "rebase"], "rebase")
    assert options["commit_texts"] == {"squash": {"title": "Totals (#7)", "message": "* contribution"}}
    assert (options["blockers"], options["branch_deletion"]) == ([], "optional")


def test_default_method_falls_back_to_the_first_allowed_one(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    fake_gh.configure(merge_settings={"mergeCommitAllowed": False, "viewerDefaultMergeMethod": "MERGE"})

    assert merge_options(api, review)["default_method"] == "squash"


def test_prefills_the_commit_text_of_merge_and_squash(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)

    texts = merge_options(api, review)["commit_texts"]

    assert texts == {
        "merge": {"title": "Merge pull request #7 from bob/feature", "message": "Totals"},
        "squash": {"title": "Totals (#7)", "message": "* contribution"},
    }


def test_explains_why_merging_is_blocked(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    status = {"mergeStateStatus": "BLOCKED", "reviewDecision": "REVIEW_REQUIRED", "statusCheckRollup": {"state": "FAILURE"}}
    fake_gh.configure(merge_status=status)

    assert merge_options(api, review)["blockers"] == ["An approving review is required.", "Some checks are failing."]

    fake_gh.configure(merge_status={"mergeable": "CONFLICTING", "mergeStateStatus": "DIRTY", "isDraft": True})

    assert merge_options(api, review)["blockers"] == [
        "This pull request is still a draft.",
        "This branch has conflicts with the base branch that must be resolved.",
    ]


def test_blocked_by_protection_rules_without_a_known_reason(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    fake_gh.configure(merge_status={"mergeStateStatus": "BLOCKED"})

    assert merge_options(api, review)["blockers"] == ["The branch protection rules of the base branch block merging."]


def test_squash_merges_with_the_edited_text_and_refreshes_the_state(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)

    result = merge(api, review, title="Sum the totals (#7)", message="")

    assert result == {"state": "MERGED", "branch_deleted": False, "branch_error": None, "enqueued": False}
    assert fake_gh.state()["merged"] == {"merge_method": "squash", "sha": pull_head(fake_gh), "commit_message": "", "commit_title": "Sum the totals (#7)"}
    assert api.call("GET", f"/reviews/{review}")["pull_request"]["state"] == "MERGED"
    assert deleted_branches(fake_gh) == []
    assert async_merge_calls(fake_gh) == []


def test_rebase_sends_no_commit_text(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)

    merge(api, review, method="rebase", title="ignored", message="ignored")

    assert fake_gh.state()["merged"] == {"merge_method": "rebase", "sha": pull_head(fake_gh)}


def test_deletes_the_head_branch_after_merging(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)

    result = merge(api, review, delete_branch=True)

    assert (result["state"], result["branch_deleted"]) == ("MERGED", True)
    assert deleted_branches(fake_gh) == ["acme/widgets:feature"]


def test_leaves_deletion_to_github_when_the_repository_deletes_merged_branches(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    fake_gh.configure(merge_settings={"deleteBranchOnMerge": True})

    assert merge_options(api, review)["branch_deletion"] == "automatic"
    assert merge(api, review, delete_branch=True)["branch_deleted"] is True
    assert deleted_branches(fake_gh) == []


def test_reports_a_branch_that_could_not_be_deleted(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    fake_gh.configure(fail_on=["git/refs/heads"])

    result = merge(api, review, delete_branch=True)

    assert result["state"] == "MERGED"
    assert result["branch_error"] == "The pull request was merged, but its branch could not be deleted: HTTP 422: Unprocessable Entity"


def test_a_refused_merge_shows_the_reason_from_github(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    fake_gh.configure(merge_error="Pull Request is not mergeable (HTTP 405)")

    error = merge(api, review, 502)

    assert error["detail"] == "Pull Request is not mergeable (HTTP 405)"
    assert api.call("GET", f"/reviews/{review}")["pull_request"]["state"] != "MERGED"


def test_refuses_a_head_that_moved_since_the_options_were_read(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    head = pull_head(fake_gh)
    point_pull_request_at(fake_gh, "1" * 40)

    error = api.call("POST", f"/reviews/{review}/forge/merge", 502, {"method": "merge", "head_sha": head})

    assert "Head branch was modified" in error["detail"]


def test_blocks_merging_commits_pushed_after_the_review(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    reviewed = pull_head(fake_gh)
    point_pull_request_at(fake_gh, "1" * 40)

    blockers = merge_options(api, review)["blockers"]
    error = api.call("POST", f"/reviews/{review}/forge/merge", 409, {"method": "merge", "head_sha": "1" * 40})

    expected = f"The pull request head (11111111) differs from the reviewed head ({reviewed[:8]}). Sync to review the new commits before merging."
    assert (blockers, error["detail"]) == ([expected], expected)
    assert "merged" not in fake_gh.state()


def test_refuses_a_method_the_repository_does_not_allow(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    fake_gh.configure(merge_settings={"rebaseMergeAllowed": False})

    error = merge(api, review, 400, method="rebase")

    assert error["detail"] == "This repository does not allow the rebase merge method"
    assert "merged" not in fake_gh.state()


def test_says_whether_the_pull_request_is_part_of_a_stack(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)

    assert merge_options(api, review)["stacked"] is False

    fake_gh.configure(stacked=True)

    assert merge_options(api, review)["stacked"] is True


def test_merges_a_stacked_pull_request_through_the_async_merge_api(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    stack(fake_gh, polls=["pending", "merged"])

    result = merge(api, review, title="Sum the totals (#7)", message="* contribution", delete_branch=True)

    assert result == {"state": "MERGED", "branch_deleted": True, "branch_error": None, "enqueued": False}
    expected = {"merge_method": "squash", "sha": pull_head(fake_gh), "commit_message": "* contribution", "commit_title": "Sum the totals (#7)"}
    assert fake_gh.state()["async_merge_request"] == expected
    assert fake_gh.state()["async_merge_polls"] == ["merge-uuid-1", "merge-uuid-1"]
    assert fake_gh.clock.sleeps == [1.0, 2.0]
    assert "merged" not in fake_gh.state()
    assert deleted_branches(fake_gh) == ["acme/widgets:feature"]
    assert pull_state(api, review) == "MERGED"


def test_follows_the_async_merge_already_requested(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    stack(fake_gh, "conflict", ["merged"])

    result = merge(api, review)

    assert result["state"] == "MERGED"
    assert fake_gh.state()["async_merge_polls"] == ["merge-uuid-existing"]


def test_an_already_merged_stacked_pull_request_needs_no_polling(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    stack(fake_gh, "merged")

    assert merge(api, review)["state"] == "MERGED"
    assert "async_merge_polls" not in fake_gh.state()


def test_a_failed_async_merge_shows_the_reason_from_github(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    stack(fake_gh, polls=["failed"])

    error = merge(api, review, 502, delete_branch=True)

    assert error["detail"] == 'Required status check "ci" is failing.'
    assert deleted_branches(fake_gh) == []
    assert pull_state(api, review) != "MERGED"


def test_a_refused_async_merge_request_shows_the_reason_from_github(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    stack(fake_gh, "failed")

    assert merge(api, review, 502)["detail"] == "Pull request is in draft state."
    assert "async_merge_polls" not in fake_gh.state()


def test_explains_when_the_async_merge_api_is_not_available(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    stack(fake_gh, "unavailable")

    error = merge(api, review, 502)

    assert "asynchronous merge API, which is not available" in error["detail"]


def test_stops_waiting_for_an_async_merge_that_does_not_finish(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    stack(fake_gh)

    error = merge(api, review, 502, delete_branch=True)

    assert error["detail"].startswith("GitHub is still merging this stacked pull request in the background.")
    assert sum(fake_gh.clock.sleeps) == 90.0
    assert max(fake_gh.clock.sleeps) == 10.0
    assert deleted_branches(fake_gh) == []
    assert pull_state(api, review) != "MERGED"


def test_keeps_the_branch_of_a_stacked_pull_request_added_to_the_merge_queue(api: ApiClient, git_repo: GitFixture, fake_gh: FakeGh) -> None:
    review = setup_review(api, git_repo, fake_gh)
    stack(fake_gh, polls=["enqueued"])

    result = merge(api, review, delete_branch=True)

    assert result == {"state": "OPEN", "branch_deleted": False, "branch_error": None, "enqueued": True}
    assert deleted_branches(fake_gh) == []
    assert pull_state(api, review) == "OPEN"
