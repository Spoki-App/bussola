from tests.apiclient import ApiClient, Json
from tests.gitrepo import GitFixture

TWO_FUNCTIONS = "def first():\n    return 1\n\n\ndef second():\n    return 2\n"
CHANGED_FUNCTIONS = TWO_FUNCTIONS.replace("return 1", "return 10").replace("return 2", "return 20")
BASE_CONFIG = "name = demo\nport = 80\nhost = local\n"
HEAD_CONFIG = "name = demo\nport = 8080\nhost = local\ndebug = true\n"


def feature_with(git_repo: GitFixture, base: dict[str, str], change: dict[str, str]) -> None:
    git_repo.commit(base, "base")
    git_repo.branch("feature")
    git_repo.commit(change, "feature")


def ids(api: ApiClient, review: int, *names: str) -> list[int]:
    return [api.unit(review, name)["id"] for name in names]


def bulk_approve(api: ApiClient, review: int, expected: int = 200, **body: Json) -> Json:
    return api.call("POST", f"/reviews/{review}/approvals/bulk", expected, body)


def bulk_revoke(api: ApiClient, review: int, expected: int = 200, **body: Json) -> Json:
    return api.call("POST", f"/reviews/{review}/approvals/bulk-revoke", expected, body)


def switch_reviewer(git_repo: GitFixture, email: str, name: str) -> None:
    git_repo.git("config", "user.email", email)
    git_repo.git("config", "user.name", name)


def start_two_files(git_repo: GitFixture, api: ApiClient) -> int:
    feature_with(git_repo, {"app.py": TWO_FUNCTIONS, "lib.py": TWO_FUNCTIONS}, {"app.py": CHANGED_FUNCTIONS, "lib.py": CHANGED_FUNCTIONS})
    return api.start_review()


def start_config(git_repo: GitFixture, api: ApiClient) -> int:
    feature_with(git_repo, {"settings.ini": BASE_CONFIG, "app.py": TWO_FUNCTIONS}, {"settings.ini": HEAD_CONFIG, "app.py": CHANGED_FUNCTIONS})
    return api.start_review()


def test_bulk_approve_approves_only_the_selected_units(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)
    selected = ids(api, review, "app.py::first", "lib.py::second")

    result = bulk_approve(api, review, unit_ids=selected)

    assert result["approved_unit_ids"] == selected
    assert result["skipped_unit_ids"] == []
    assert sorted((approval["path"], approval["qualified_name"]) for approval in result["approvals"]) == [("app.py", "first"), ("lib.py", "second")]
    assert api.states(review) == {"app.py::first": "approved", "app.py::second": "new", "lib.py::first": "new", "lib.py::second": "approved"}


def test_bulk_approve_takes_whole_files_and_units_together_without_duplicates(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)

    result = bulk_approve(api, review, unit_ids=ids(api, review, "app.py::first", "lib.py::first"), paths=["app.py", "app.py"])

    assert len(result["approvals"]) == 3
    assert api.states(review) == {"app.py::first": "approved", "app.py::second": "approved", "lib.py::first": "approved", "lib.py::second": "new"}


def test_bulk_approve_skips_units_already_approved(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)
    api.approve(review, "app.py::first")
    first, second = ids(api, review, "app.py::first", "app.py::second")

    result = bulk_approve(api, review, paths=["app.py"])

    assert result["approved_unit_ids"] == [second]
    assert result["skipped_unit_ids"] == [first]
    assert [approval["qualified_name"] for approval in result["approvals"]] == ["second"]


def test_bulk_approve_confirms_removals(api: ApiClient, git_repo: GitFixture) -> None:
    feature_with(git_repo, {"app.py": TWO_FUNCTIONS}, {"app.py": "def first():\n    return 10\n"})
    review = api.start_review()

    bulk_approve(api, review, paths=["app.py"])

    assert api.states(review) == {"app.py::first": "approved", "app.py::second": "approved"}
    assert api.unit(review, "app.py::second")["action"] == "revoke"


def test_bulk_approve_leaves_units_approved_under_another_name_as_they_are(api: ApiClient, git_repo: GitFixture) -> None:
    feature_with(git_repo, {"app.py": TWO_FUNCTIONS}, {"app.py": TWO_FUNCTIONS.replace("first", "primary")})
    review = api.start_review()
    api.approve(review, "app.py::primary")
    git_repo.commit({"app.py": TWO_FUNCTIONS.replace("first", "main_one")})
    api.refresh(review)
    moved = api.unit(review, "app.py::main_one")

    result = bulk_approve(api, review, unit_ids=[moved["id"]])

    assert moved["action"] == "approve_under_name"
    assert result == {"approvals": [], "approved_unit_ids": [], "skipped_unit_ids": [moved["id"]]}
    assert api.unit(review, "app.py::main_one")["state"] == "approved_moved"


def test_bulk_approve_is_all_or_nothing(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)
    first = ids(api, review, "app.py::first")

    missing_unit = bulk_approve(api, review, 404, unit_ids=[*first, 999_999])
    missing_path = bulk_approve(api, review, 404, unit_ids=first, paths=["nowhere.py"])

    assert "999999" in missing_unit["detail"]
    assert "nowhere.py" in missing_path["detail"]
    assert set(api.states(review).values()) == {"new"}


def test_bulk_approve_needs_a_target(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)

    bulk_approve(api, review, 422)
    bulk_approve(api, review, 422, unit_ids=[], paths=[])


def test_bulk_approve_refuses_units_of_another_revision(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)
    old_revision = api.call("GET", f"/reviews/{review}")["latest_revision"]["id"]
    old_first = ids(api, review, "app.py::first")
    git_repo.commit({"app.py": CHANGED_FUNCTIONS.replace("return 10", "return 11")})
    api.refresh(review)

    bulk_approve(api, review, 404, unit_ids=old_first)
    result = bulk_approve(api, review, unit_ids=old_first, revision_id=old_revision)

    assert result["approved_unit_ids"] == old_first
    assert api.states(review)["app.py::first"] == "changed"


def test_bulk_approve_refuses_a_revision_of_another_review(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)
    git_repo.branch("other")
    other = api.start_review(head="other")
    other_revision = api.call("GET", f"/reviews/{other}")["latest_revision"]["id"]

    bulk_approve(api, review, 404, paths=["app.py"], revision_id=other_revision)


def test_bulk_revoke_returns_units_to_review(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)
    bulk_approve(api, review, paths=["app.py", "lib.py"])
    selected = ids(api, review, "app.py::first", "lib.py::second")

    result = bulk_revoke(api, review, unit_ids=selected)

    assert result["revoked_unit_ids"] == selected
    assert result["skipped_unit_ids"] == []
    assert all(approval["revoked_at"] is not None for approval in result["approvals"])
    assert api.states(review) == {"app.py::first": "new", "app.py::second": "approved", "lib.py::first": "approved", "lib.py::second": "new"}


def test_bulk_revoke_by_path_revokes_line_approvals_without_loading_diffs(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_config(git_repo, api)
    api.approve_rows(review, "settings.ini", head_range=(2, 2), base_range=(2, 2))
    assert api.unit(review, "settings.ini")["state"] == "partial"

    result = bulk_revoke(api, review, paths=["settings.ini"])

    assert sorted(row["line_text"] for row in result["row_approvals"]) == ["port = 80", "port = 8080"]
    assert result["approvals"] == []
    unit = api.unit(review, "settings.ini")
    assert (unit["state"], unit["rows_approved"], unit["action"]) == ("new", 0, "approve")


def test_bulk_revoke_undoes_a_unit_approved_line_by_line(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_config(git_repo, api)
    api.approve_rows(review, "settings.ini", head_range=(2, 2), base_range=(2, 2))
    api.approve_rows(review, "settings.ini", head_range=(1, 4))
    assert api.unit(review, "settings.ini")["action"] == "revoke_lines"

    result = bulk_revoke(api, review, unit_ids=ids(api, review, "settings.ini"))

    assert len(result["row_approvals"]) == 3
    assert api.states(review)["settings.ini"] == "new"


def test_bulk_revoke_clears_both_the_unit_approval_and_its_line_approvals(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_config(git_repo, api)
    api.approve_rows(review, "settings.ini", head_range=(4, 4))
    api.approve(review, "settings.ini")

    result = bulk_revoke(api, review, paths=["settings.ini"])

    assert len(result["approvals"]) == 1
    assert [row["line_text"] for row in result["row_approvals"]] == ["debug = true"]
    assert api.states(review)["settings.ini"] == "new"


def test_bulk_revoke_skips_units_that_are_not_approved(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)
    api.approve(review, "app.py::first")
    api.approve(review, "app.py::second")
    git_repo.commit({"app.py": CHANGED_FUNCTIONS.replace("return 10", "return 11")})
    api.refresh(review)
    changed, approved, new = ids(api, review, "app.py::first", "app.py::second", "lib.py::first")

    result = bulk_revoke(api, review, unit_ids=[changed, approved, new])

    assert result["revoked_unit_ids"] == [approved]
    assert sorted(result["skipped_unit_ids"]) == sorted([changed, new])
    assert api.states(review) == {"app.py::first": "changed", "app.py::second": "new", "lib.py::first": "new", "lib.py::second": "new"}
    assert api.diff(review, "app.py::first")["mode"] == "approved"


def test_bulk_revoke_leaves_units_approved_under_another_name(api: ApiClient, git_repo: GitFixture) -> None:
    feature_with(git_repo, {"app.py": TWO_FUNCTIONS}, {"app.py": TWO_FUNCTIONS.replace("first", "primary")})
    review = api.start_review()
    api.approve(review, "app.py::primary")
    git_repo.commit({"app.py": TWO_FUNCTIONS.replace("first", "main_one")})
    api.refresh(review)

    result = bulk_revoke(api, review, paths=["app.py"])

    assert result["revoked_unit_ids"] == []
    assert api.unit(review, "app.py::main_one")["state"] == "approved_moved"


def test_bulk_revoke_touches_only_the_current_reviewers_approvals(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_config(git_repo, api)
    api.approve(review, "app.py::first")
    api.approve_rows(review, "settings.ini", head_range=(4, 4))

    switch_reviewer(git_repo, "bob@example.com", "Bob")
    api.approve(review, "app.py::first")
    bob_revoked = bulk_revoke(api, review, paths=["app.py", "settings.ini"])
    bob_states = api.states(review)

    switch_reviewer(git_repo, "alice@example.com", "Alice")
    alice_unit = api.unit(review, "settings.ini")

    assert [approval["qualified_name"] for approval in bob_revoked["approvals"]] == ["first"]
    assert bob_revoked["row_approvals"] == []
    assert bob_states["app.py::first"] == "new"
    assert api.states(review)["app.py::first"] == "approved"
    assert (alice_unit["state"], alice_unit["rows_approved"]) == ("partial", 1)


def test_bulk_revoke_is_all_or_nothing(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)
    bulk_approve(api, review, paths=["app.py"])

    bulk_revoke(api, review, 404, paths=["app.py", "nowhere.py"])
    bulk_revoke(api, review, 422)

    assert api.states(review)["app.py::first"] == "approved"


def test_review_progress_follows_bulk_actions(api: ApiClient, git_repo: GitFixture) -> None:
    review = start_two_files(git_repo, api)

    bulk_approve(api, review, paths=["app.py", "lib.py"])
    approved = api.call("GET", f"/reviews/{review}")["approved"]
    bulk_revoke(api, review, paths=["lib.py"])

    assert approved == 4
    assert api.call("GET", f"/reviews/{review}")["approved"] == 2
