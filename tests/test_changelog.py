import re
from collections.abc import Mapping
from pathlib import Path

import pytest
from changelog import (
    CHANGELOG,
    EM_DASH,
    FRAGMENTS_DIR,
    HOW_TO,
    Change,
    ChangelogError,
    Fragment,
    assemble,
    check,
    check_changes,
    fragment_category,
    fragment_problems,
    main,
    parse_fragment,
    read_fragments,
    release,
    release_notes,
    verify_release,
)

from tests.gitrepo import GitFixture

ROOT = Path(__file__).resolve().parent.parent
HEADER = """# Changelog

All notable changes are listed here.

## [Unreleased]
"""
PREVIOUS = """## [0.1.0] - 2026-01-01

### Added

- The first release.
"""
DATE = "2026-12-17"


def changelog_with(unreleased: str = "") -> str:
    body = f"\n{unreleased.strip()}\n" if unreleased.strip() else ""
    return f"{HEADER}{body}\n{PREVIOUS}"


def fragment(name: str, text: str) -> Fragment:
    return parse_fragment(name, text)


def reader(files: Mapping[str, str]):
    def read(path: str) -> str:
        return files[path]

    return read


def pyproject(version: str) -> str:
    return f'[project]\nname = "demo"\nversion = "{version}"\n'


@pytest.mark.parametrize(
    ("name", "category"),
    [
        ("bulk-approve.added.md", "added"),
        ("tabs.changed.md", "changed"),
        ("old-flag.deprecated.md", "deprecated"),
        ("legacy-api.removed.md", "removed"),
        ("issue-220.fixed.md", "fixed"),
        ("token-leak.security.md", "security"),
        ("a1.fixed.md", "fixed"),
    ],
)
def test_a_valid_name_gives_its_category(name: str, category: str) -> None:
    assert fragment_category(name) == category


@pytest.mark.parametrize(
    "name",
    [
        "bulk-approve.md",
        "bulk-approve.added",
        "bulk-approve.added.txt",
        "Bulk-Approve.added.md",
        "bulk_approve.added.md",
        "bulk approve.added.md",
        "-bulk.added.md",
        "bulk-.added.md",
        "bulk--approve.added.md",
        "bulk-approve.Added.md",
        "bulk-approve.feature.md",
        ".added.md",
        "nested/bulk.added.md",
        "bulk.approve.added.md",
    ],
)
def test_an_invalid_name_has_no_category_and_is_reported(name: str) -> None:
    assert fragment_category(name) is None
    assert fragment_problems(name, "- Something.\n") == [f"{FRAGMENTS_DIR}/{name}: the name must be <short-slug>.<category>.md"]


def test_a_fragment_with_list_items_and_indented_continuations_is_valid() -> None:
    text = "- First entry.\n- Second entry that goes on\n  over an indented line.\n\n\n"

    assert fragment_problems("demo.added.md", text) == []
    assert fragment("demo.added.md", text) == Fragment("demo.added.md", "added", ("- First entry.", "- Second entry that goes on", "  over an indented line."))


@pytest.mark.parametrize("text", ["", "\n", "   \n\t\n"])
def test_an_empty_fragment_is_rejected(text: str) -> None:
    assert fragment_problems("demo.fixed.md", text) == [f"{FRAGMENTS_DIR}/demo.fixed.md: the file is empty"]


@pytest.mark.parametrize(
    ("text", "problem"),
    [
        ("Fixed the thing.\n", 'the first line must be a list item starting with "- "'),
        ("* Fixed the thing.\n", 'the first line must be a list item starting with "- "'),
        ("### Fixed\n- Fixed the thing.\n", 'the first line must be a list item starting with "- "'),
        ("- One.\n\n- Two.\n", "blank lines are not allowed"),
        ("- One.\n-  \n", "the list item is empty"),
        ("- One.\nnot indented\n", 'each line must start a list item with "- " or continue one with an indent'),
        ("- One.\n## Heading\n", 'each line must start a list item with "- " or continue one with an indent'),
        (f"- One {EM_DASH} two.\n", "instead of an em dash"),
    ],
)
def test_a_malformed_fragment_says_what_is_wrong(text: str, problem: str) -> None:
    problems = fragment_problems("demo.fixed.md", text)

    assert any(problem in item for item in problems), problems
    with pytest.raises(ChangelogError, match=re.escape("demo.fixed.md")):
        parse_fragment("demo.fixed.md", text)


def test_read_fragments_skips_the_readme_and_sorts_by_name(tmp_path: Path) -> None:
    (tmp_path / "README.md").write_text("# Not a fragment\n")
    (tmp_path / "zeta.fixed.md").write_text("- Zeta.\n")
    (tmp_path / "alpha.added.md").write_text("- Alpha.\n")

    assert [item.name for item in read_fragments(tmp_path)] == ["alpha.added.md", "zeta.fixed.md"]


def test_read_fragments_of_a_missing_folder_is_empty(tmp_path: Path) -> None:
    assert read_fragments(tmp_path / "missing") == []


def test_read_fragments_reports_every_problem_at_once(tmp_path: Path) -> None:
    (tmp_path / "good.added.md").write_text("- Good.\n")
    (tmp_path / "empty.fixed.md").write_text("")
    (tmp_path / "wrong-name.md").write_text("- Wrong.\n")
    (tmp_path / "binary.fixed.md").write_bytes(b"- \xff\xfe\n")
    (tmp_path / "nested").mkdir()

    with pytest.raises(ChangelogError) as raised:
        read_fragments(tmp_path)

    message = str(raised.value)
    assert "empty.fixed.md: the file is empty" in message
    assert "wrong-name.md: the name must be" in message
    assert "binary.fixed.md: the file is not UTF-8 text" in message
    assert "nested: only files are allowed" in message
    assert "good.added.md" not in message


def test_assemble_groups_fragments_in_keep_a_changelog_order() -> None:
    fragments = [
        fragment("leak.security.md", "- Security fix."),
        fragment("bug.fixed.md", "- Bug fix."),
        fragment("old.removed.md", "- Removal."),
        fragment("flag.deprecated.md", "- Deprecation."),
        fragment("tweak.changed.md", "- Change."),
        fragment("feature.added.md", "- Addition."),
    ]

    result = assemble(changelog_with(), fragments, "0.2.0", DATE)

    assert result == (
        f"{HEADER}\n## [0.2.0] - {DATE}\n\n"
        "### Added\n\n- Addition.\n\n"
        "### Changed\n\n- Change.\n\n"
        "### Deprecated\n\n- Deprecation.\n\n"
        "### Removed\n\n- Removal.\n\n"
        "### Fixed\n\n- Bug fix.\n\n"
        "### Security\n\n- Security fix.\n\n"
        f"{PREVIOUS}"
    )


def test_assemble_leaves_out_empty_categories_and_sorts_fragments_by_name() -> None:
    fragments = [fragment("zeta.fixed.md", "- Zeta."), fragment("alpha.fixed.md", "- Alpha.\n  More of alpha.")]

    result = assemble(changelog_with(), fragments, "0.2.0", DATE)

    assert f"## [0.2.0] - {DATE}\n\n### Fixed\n\n- Alpha.\n  More of alpha.\n- Zeta.\n\n## [0.1.0]" in result
    assert "### Added\n\n- The first release." in result
    assert result.count("### ") == 2


def test_assemble_keeps_the_entries_already_under_unreleased_before_the_fragments() -> None:
    unreleased = "### Added\n\n- Existing addition.\n- Another one.\n\n### Fixed\n\n- Existing fix.\n"
    fragments = [fragment("new.added.md", "- New addition."), fragment("new.changed.md", "- New change.")]

    result = assemble(changelog_with(unreleased), fragments, "0.2.0", DATE)

    assert result == (
        f"{HEADER}\n## [0.2.0] - {DATE}\n\n"
        "### Added\n\n- Existing addition.\n- Another one.\n- New addition.\n\n"
        "### Changed\n\n- New change.\n\n"
        "### Fixed\n\n- Existing fix.\n\n"
        f"{PREVIOUS}"
    )


def test_assemble_releases_entries_under_unreleased_without_fragments() -> None:
    result = assemble(changelog_with("### Fixed\n\n- Existing fix.\n"), [], "0.2.0", DATE)

    assert f"## [Unreleased]\n\n## [0.2.0] - {DATE}\n\n### Fixed\n\n- Existing fix.\n\n## [0.1.0]" in result


def test_assemble_of_a_changelog_with_no_release_yet() -> None:
    result = assemble(HEADER, [fragment("first.added.md", "- First.")], "0.1.0", DATE)

    assert result == f"{HEADER}\n## [0.1.0] - {DATE}\n\n### Added\n\n- First.\n"


def test_assemble_twice_keeps_both_releases_in_order() -> None:
    first = assemble(changelog_with(), [fragment("one.added.md", "- One.")], "0.2.0", DATE)
    second = assemble(first, [fragment("two.fixed.md", "- Two.")], "0.3.0", "2026-12-18")

    assert second.index("## [Unreleased]") < second.index("## [0.3.0] - 2026-12-18") < second.index("## [0.2.0]") < second.index("## [0.1.0]")
    assert release_notes(second, "0.3.0") == "### Fixed\n\n- Two.\n"
    assert release_notes(second, "0.2.0") == "### Added\n\n- One.\n"


@pytest.mark.parametrize(
    ("changelog", "version", "date", "message"),
    [
        (changelog_with(), "1.2", DATE, "the version must be X.Y.Z"),
        (changelog_with(), "v1.2.3", DATE, "the version must be X.Y.Z"),
        (changelog_with(), "0.2.0", "17/12/2026", "the date must be YYYY-MM-DD"),
        (changelog_with(), "0.1.0", DATE, "already has a section for 0.1.0"),
        (PREVIOUS, "0.2.0", DATE, "has no ## \\[Unreleased\\] heading"),
        (changelog_with("### Improved\n\n- Something.\n"), "0.2.0", DATE, "unknown heading"),
        (changelog_with("### added\n\n- Something.\n"), "0.2.0", DATE, "unknown heading"),
        (changelog_with("- Not under a heading.\n"), "0.2.0", DATE, "is not under a ### category heading"),
    ],
)
def test_assemble_refuses_what_it_cannot_release_cleanly(changelog: str, version: str, date: str, message: str) -> None:
    with pytest.raises(ChangelogError, match=message):
        assemble(changelog, [fragment("demo.added.md", "- Demo.")], version, date)


def test_assemble_with_nothing_pending_is_refused() -> None:
    with pytest.raises(ChangelogError, match="nothing to release"):
        assemble(changelog_with("### Added\n\n"), [], "0.2.0", DATE)


def write_project(root: Path, files: Mapping[str, str]) -> None:
    for path, text in files.items():
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(text)


def test_release_writes_the_changelog_and_deletes_only_the_consumed_fragments(tmp_path: Path) -> None:
    write_project(
        tmp_path,
        {
            CHANGELOG: changelog_with(),
            f"{FRAGMENTS_DIR}/README.md": "# Fragments\n",
            f"{FRAGMENTS_DIR}/one.added.md": "- One.\n",
            f"{FRAGMENTS_DIR}/two.fixed.md": "- Two.\n",
        },
    )

    consumed = release(tmp_path, "0.2.0", DATE)

    assert [path.name for path in consumed] == ["one.added.md", "two.fixed.md"]
    assert sorted(path.name for path in (tmp_path / FRAGMENTS_DIR).iterdir()) == ["README.md"]
    assert release_notes((tmp_path / CHANGELOG).read_text(), "0.2.0") == "### Added\n\n- One.\n\n### Fixed\n\n- Two.\n"
    assert verify_release(tmp_path, "0.2.0") == "### Added\n\n- One.\n\n### Fixed\n\n- Two.\n"


def test_a_failed_release_changes_nothing(tmp_path: Path) -> None:
    write_project(tmp_path, {CHANGELOG: changelog_with(), f"{FRAGMENTS_DIR}/one.added.md": "- One.\n", f"{FRAGMENTS_DIR}/bad.fixed.md": ""})

    with pytest.raises(ChangelogError, match=re.escape("bad.fixed.md: the file is empty")):
        release(tmp_path, "0.2.0", DATE)

    assert (tmp_path / CHANGELOG).read_text() == changelog_with()
    assert sorted(path.name for path in (tmp_path / FRAGMENTS_DIR).iterdir()) == ["bad.fixed.md", "one.added.md"]


def test_release_notes_of_a_missing_or_empty_section_are_refused() -> None:
    with pytest.raises(ChangelogError, match=re.escape("no ## [9.9.9] - YYYY-MM-DD section")):
        release_notes(changelog_with(), "9.9.9")
    with pytest.raises(ChangelogError, match=re.escape("the 0.2.0 section of CHANGELOG.md is empty")):
        release_notes(f"{HEADER}\n## [0.2.0] - {DATE}\n\n{PREVIOUS}", "0.2.0")


def test_release_notes_do_not_match_a_longer_version() -> None:
    changelog = f"{HEADER}\n## [0.1.10] - {DATE}\n\n- Ten.\n\n{PREVIOUS}"

    assert release_notes(changelog, "0.1.0") == "### Added\n\n- The first release.\n"


def test_verify_release_refuses_pending_fragments(tmp_path: Path) -> None:
    write_project(tmp_path, {CHANGELOG: changelog_with(), f"{FRAGMENTS_DIR}/late.fixed.md": "- Late.\n"})

    with pytest.raises(ChangelogError, match=re.escape("still has fragments not released: late.fixed.md")):
        verify_release(tmp_path, "0.1.0")


def test_a_pull_request_with_a_valid_fragment_passes() -> None:
    changes = [Change("M", "src/app.py"), Change("A", f"{FRAGMENTS_DIR}/demo.fixed.md")]

    assert check_changes(changes, reader({f"{FRAGMENTS_DIR}/demo.fixed.md": "- Fixed it.\n"}), reader({})) == []


def test_a_pull_request_without_a_fragment_fails_with_the_pattern_and_an_example() -> None:
    problems = check_changes([Change("M", "src/app.py")], reader({}), reader({}))

    assert problems == [f"this pull request adds no changelog fragment in {FRAGMENTS_DIR}.", HOW_TO]
    assert f"{FRAGMENTS_DIR}/<short-slug>.<category>.md" in HOW_TO
    assert f"{FRAGMENTS_DIR}/bulk-approve.added.md" in HOW_TO


def test_changing_only_the_fragments_readme_does_not_count_as_a_fragment() -> None:
    problems = check_changes([Change("M", f"{FRAGMENTS_DIR}/README.md")], reader({}), reader({}))

    assert problems[0] == f"this pull request adds no changelog fragment in {FRAGMENTS_DIR}."


def test_a_pull_request_that_only_changes_an_existing_fragment_still_needs_a_new_one() -> None:
    problems = check_changes([Change("M", f"{FRAGMENTS_DIR}/old.fixed.md")], reader({f"{FRAGMENTS_DIR}/old.fixed.md": "- Better.\n"}), reader({}))

    assert problems == [f"this pull request adds no changelog fragment in {FRAGMENTS_DIR}.", HOW_TO]


def test_an_invalid_added_or_changed_fragment_fails() -> None:
    files = {f"{FRAGMENTS_DIR}/new.added.md": "Not a list item.\n", f"{FRAGMENTS_DIR}/old.fixed.md": "", f"{FRAGMENTS_DIR}/wrong.md": "- Wrong.\n"}
    changes = [Change("A", path) for path in files if "old" not in path] + [Change("M", f"{FRAGMENTS_DIR}/old.fixed.md")]

    problems = check_changes(changes, reader(files), reader({}))

    assert any("new.added.md: the first line must be a list item" in problem for problem in problems)
    assert any("old.fixed.md: the file is empty" in problem for problem in problems)
    assert any("wrong.md: the name must be" in problem for problem in problems)
    assert problems[-1] == HOW_TO


def test_a_nested_fragment_is_rejected() -> None:
    path = f"{FRAGMENTS_DIR}/nested/demo.added.md"

    problems = check_changes([Change("A", path)], reader({path: "- Demo.\n"}), reader({}))

    assert problems == [f"{FRAGMENTS_DIR}/nested/demo.added.md: the name must be <short-slug>.<category>.md", HOW_TO]


def test_a_deleted_fragment_is_not_read_or_validated() -> None:
    changes = [Change("D", f"{FRAGMENTS_DIR}/gone.md"), Change("A", f"{FRAGMENTS_DIR}/new.added.md")]

    assert check_changes(changes, reader({f"{FRAGMENTS_DIR}/new.added.md": "- New.\n"}), reader({})) == []


def test_editing_the_changelog_directly_fails_even_with_a_fragment() -> None:
    changes = [Change("M", CHANGELOG), Change("A", f"{FRAGMENTS_DIR}/demo.added.md"), Change("M", "src/app.py")]

    problems = check_changes(changes, reader({f"{FRAGMENTS_DIR}/demo.added.md": "- Demo.\n"}), reader({}))

    assert problems == [f"{CHANGELOG} is edited directly. Only a release changes it, by collecting the fragments in {FRAGMENTS_DIR}.", HOW_TO]


def test_editing_only_the_changelog_fails() -> None:
    problems = check_changes([Change("M", CHANGELOG)], reader({}), reader({}))

    assert problems[0].startswith(f"{CHANGELOG} is edited directly")


def release_pull_request(deleted: Mapping[str, str], extra: tuple[Change, ...] = ()) -> tuple[list[Change], dict[str, str], dict[str, str]]:
    base_changelog = changelog_with("### Fixed\n\n- Existing fix.\n")
    fragments = [fragment(Path(path).name, text) for path, text in deleted.items()]
    head = {CHANGELOG: assemble(base_changelog, fragments, "0.2.0", DATE), "pyproject.toml": pyproject("0.2.0")}
    base = {CHANGELOG: base_changelog, "pyproject.toml": pyproject("0.1.0"), **deleted}
    changes = [Change("M", CHANGELOG), Change("M", "pyproject.toml"), Change("M", "uv.lock"), *(Change("D", path) for path in deleted), *extra]
    return changes, head, base


def test_a_release_pull_request_that_collects_the_fragments_passes() -> None:
    changes, head, base = release_pull_request({f"{FRAGMENTS_DIR}/one.added.md": "- One.\n", f"{FRAGMENTS_DIR}/two.fixed.md": "- Two\n  continued.\n"})

    assert check_changes(changes, reader(head), reader(base)) == []


def test_a_release_pull_request_that_loses_a_fragment_fails() -> None:
    changes, head, base = release_pull_request({f"{FRAGMENTS_DIR}/one.added.md": "- One.\n"})
    head[CHANGELOG] = head[CHANGELOG].replace("- One.\n", "")

    assert check_changes(changes, reader(head), reader(base)) == [f"{FRAGMENTS_DIR}/one.added.md was deleted but its entries are not in {CHANGELOG}: '- One.'"]


def test_a_release_pull_request_without_the_version_section_fails() -> None:
    changes, head, base = release_pull_request({f"{FRAGMENTS_DIR}/one.added.md": "- One.\n"})
    head["pyproject.toml"] = pyproject("0.3.0")

    assert check_changes(changes, reader(head), reader(base)) == [
        f"a release must add a ## [0.3.0] - YYYY-MM-DD section to {CHANGELOG}, as scripts/release.sh does"
    ]


def test_a_release_pull_request_that_leaves_entries_under_unreleased_fails() -> None:
    changes, head, base = release_pull_request({f"{FRAGMENTS_DIR}/one.added.md": "- One.\n"})
    head[CHANGELOG] = head[CHANGELOG].replace("## [Unreleased]\n", "## [Unreleased]\n\n### Added\n\n- Left behind.\n", 1)

    assert check_changes(changes, reader(head), reader(base)) == ["a release must move every entry under ## [Unreleased] into the 0.2.0 section"]


def test_a_release_pull_request_with_other_changes_is_a_normal_pull_request() -> None:
    changes, head, base = release_pull_request({f"{FRAGMENTS_DIR}/one.added.md": "- One.\n"}, (Change("M", "src/app.py"),))

    problems = check_changes(changes, reader(head), reader(base))

    assert problems[0].startswith(f"{CHANGELOG} is edited directly")


def test_a_release_pull_request_that_adds_a_fragment_is_a_normal_pull_request() -> None:
    added = Change("A", f"{FRAGMENTS_DIR}/new.added.md")
    changes, head, base = release_pull_request({f"{FRAGMENTS_DIR}/one.added.md": "- One.\n"}, (added,))
    head[added.path] = "- New.\n"

    assert check_changes(changes, reader(head), reader(base))[0].startswith(f"{CHANGELOG} is edited directly")


def test_a_changelog_edit_without_a_version_bump_is_not_a_release() -> None:
    changes, head, base = release_pull_request({f"{FRAGMENTS_DIR}/one.added.md": "- One.\n"})
    changes = [change for change in changes if change.path != "pyproject.toml"]

    assert check_changes(changes, reader(head), reader(base))[0].startswith(f"{CHANGELOG} is edited directly")


@pytest.fixture
def project(tmp_path: Path) -> GitFixture:
    repo = GitFixture.create(tmp_path / "repo")
    repo.commit({CHANGELOG: changelog_with(), "pyproject.toml": pyproject("0.1.0"), "app.py": "x = 1\n", f"{FRAGMENTS_DIR}/README.md": "# Fragments\n"})
    repo.git("checkout", "-q", "-b", "feature")
    return repo


def test_check_against_git_passes_a_branch_that_adds_a_fragment(project: GitFixture) -> None:
    project.commit({"app.py": "x = 2\n", f"{FRAGMENTS_DIR}/x-two.changed.md": "- x is two.\n"})

    assert check(project.root, "main") == []
    assert main(["--root", str(project.root), "check", "--base", "main"]) == 0


def test_check_against_git_ignores_changes_made_on_the_base_after_the_branch(project: GitFixture) -> None:
    project.commit({"app.py": "x = 2\n", f"{FRAGMENTS_DIR}/x-two.changed.md": "- x is two.\n"})
    project.git("checkout", "-q", "main")
    project.commit({CHANGELOG: changelog_with() + "\n", "other.py": "y = 1\n"})
    project.git("checkout", "-q", "feature")

    assert check(project.root, "main") == []


def test_check_against_git_fails_a_branch_that_edits_the_changelog(project: GitFixture, capsys: pytest.CaptureFixture[str]) -> None:
    project.commit({CHANGELOG: changelog_with("### Added\n\n- Direct edit.\n"), "app.py": "x = 2\n"})

    assert main(["--root", str(project.root), "check", "--base", "main"]) == 1
    error = capsys.readouterr().err
    assert f"error: {CHANGELOG} is edited directly" in error
    assert "this pull request adds no changelog fragment" in error
    assert f"{FRAGMENTS_DIR}/<short-slug>.<category>.md" in error


def test_check_against_git_sees_a_renamed_fragment_as_a_new_one(project: GitFixture) -> None:
    project.git("checkout", "-q", "main")
    project.commit({f"{FRAGMENTS_DIR}/old.fixed.md": "- Old.\n"})
    project.git("checkout", "-q", "-B", "feature")
    project.git("mv", f"{FRAGMENTS_DIR}/old.fixed.md", f"{FRAGMENTS_DIR}/renamed.fixed.md")
    project.git("commit", "-q", "-m", "rename")

    assert check(project.root, "main") == []


def test_release_through_git_passes_the_release_pull_request_check(project: GitFixture, capsys: pytest.CaptureFixture[str]) -> None:
    project.git("checkout", "-q", "main")
    project.commit({f"{FRAGMENTS_DIR}/one.added.md": "- One.\n", f"{FRAGMENTS_DIR}/two.fixed.md": "- Two.\n"})
    project.git("checkout", "-q", "-B", "release")

    assert main(["--root", str(project.root), "release", "0.2.0", "--date", DATE]) == 0
    (project.root / "pyproject.toml").write_text(pyproject("0.2.0"))
    project.git("add", "-A")
    project.git("commit", "-q", "-m", "release 0.2.0")

    assert check(project.root, "main") == []
    assert main(["--root", str(project.root), "verify-release", "0.2.0"]) == 0
    capsys.readouterr()
    assert main(["--root", str(project.root), "notes", "0.2.0"]) == 0
    assert capsys.readouterr().out == "### Added\n\n- One.\n\n### Fixed\n\n- Two.\n"


def test_main_reports_errors_without_a_traceback(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    write_project(tmp_path, {CHANGELOG: changelog_with()})

    assert main(["--root", str(tmp_path), "release", "0.2.0", "--date", DATE]) == 1
    assert capsys.readouterr().err.startswith("error: nothing to release")
    assert main(["--root", str(tmp_path), "notes", "0.2.0"]) == 1


def test_the_fragments_in_the_repository_are_valid_and_release_with_the_unreleased_entries() -> None:
    fragments = [*read_fragments(ROOT / FRAGMENTS_DIR), parse_fragment("sample.added.md", "- A sample entry.\n")]
    changelog = (ROOT / CHANGELOG).read_text()

    released = assemble(changelog, fragments, "99.0.0", DATE)

    notes = release_notes(released, "99.0.0")
    for item in fragments:
        assert all(line in notes for line in item.lines)
    for line in changelog.split("\n## [Unreleased]\n", 1)[1].split("\n## [", 1)[0].splitlines():
        if line.startswith("- "):
            assert line in notes
