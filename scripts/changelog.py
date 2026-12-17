import argparse
import datetime
import re
import subprocess
import sys
import tomllib
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHANGELOG = "CHANGELOG.md"
FRAGMENTS_DIR = "changelog.d"
FRAGMENTS_README = "README.md"
RELEASE_FILES = frozenset({"pyproject.toml", "uv.lock"})
CATEGORIES = ("added", "changed", "deprecated", "removed", "fixed", "security")
FRAGMENT_NAME = re.compile(rf"^[a-z0-9]+(?:-[a-z0-9]+)*\.(?P<category>{'|'.join(CATEGORIES)})\.md$")
VERSION = re.compile(r"^\d+\.\d+\.\d+$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
UNRELEASED = "## [Unreleased]"
EM_DASH = chr(0x2014)
HOW_TO = f"""Add a changelog fragment instead: {FRAGMENTS_DIR}/<short-slug>.<category>.md
  <short-slug>  lowercase letters, digits and hyphens, such as bulk-approve
  <category>    one of {", ".join(CATEGORIES)}
  content       one or more Markdown list items, each starting with "- "
Example: {FRAGMENTS_DIR}/bulk-approve.added.md containing
  - **Bulk approve:** tick units and approve them in one step.
See {FRAGMENTS_DIR}/{FRAGMENTS_README} for the details."""


class ChangelogError(Exception):
    pass


@dataclass(frozen=True)
class Fragment:
    name: str
    category: str
    lines: tuple[str, ...]


@dataclass(frozen=True)
class Change:
    status: str
    path: str


def fragment_category(name: str) -> str | None:
    match = FRAGMENT_NAME.match(name)
    return match["category"] if match else None


def fragment_problems(name: str, text: str) -> list[str]:
    if fragment_category(name) is None:
        return [f"{FRAGMENTS_DIR}/{name}: the name must be <short-slug>.<category>.md"]
    lines = text.strip().splitlines()
    if not lines:
        return [f"{FRAGMENTS_DIR}/{name}: the file is empty"]
    problems: list[str] = []
    if not lines[0].startswith("- "):
        problems.append(f'{FRAGMENTS_DIR}/{name}: the first line must be a list item starting with "- "')
    for number, line in enumerate(lines, start=1):
        if not line.strip():
            problems.append(f"{FRAGMENTS_DIR}/{name}:{number}: blank lines are not allowed, list the entries one after another")
        elif line.rstrip() == "-":
            problems.append(f"{FRAGMENTS_DIR}/{name}:{number}: the list item is empty")
        elif not line.startswith(("- ", " ", "\t")):
            problems.append(f'{FRAGMENTS_DIR}/{name}:{number}: each line must start a list item with "- " or continue one with an indent')
        if EM_DASH in line:
            problems.append(f"{FRAGMENTS_DIR}/{name}:{number}: use a comma, colon, parentheses or a hyphen instead of an em dash")
    return problems


def parse_fragment(name: str, text: str) -> Fragment:
    problems = fragment_problems(name, text)
    category = fragment_category(name)
    if problems or category is None:
        raise ChangelogError("\n".join(problems))
    return Fragment(name, category, tuple(line.rstrip() for line in text.strip().splitlines()))


def pending_fragment_paths(directory: Path) -> list[Path]:
    if not directory.is_dir():
        return []
    return sorted(path for path in directory.iterdir() if path.name != FRAGMENTS_README)


def read_fragments(directory: Path) -> list[Fragment]:
    fragments: list[Fragment] = []
    problems: list[str] = []
    for path in pending_fragment_paths(directory):
        if not path.is_file():
            problems.append(f"{FRAGMENTS_DIR}/{path.name}: only files are allowed in {FRAGMENTS_DIR}")
            continue
        try:
            fragments.append(parse_fragment(path.name, path.read_text(encoding="utf-8")))
        except ChangelogError as error:
            problems.append(str(error))
        except UnicodeDecodeError:
            problems.append(f"{FRAGMENTS_DIR}/{path.name}: the file is not UTF-8 text")
    if problems:
        raise ChangelogError("\n".join(problems))
    return fragments


def split_unreleased(changelog: str) -> tuple[list[str], list[str], list[str]]:
    lines = changelog.splitlines()
    try:
        start = lines.index(UNRELEASED)
    except ValueError:
        raise ChangelogError(f"{CHANGELOG} has no {UNRELEASED} heading") from None
    end = next((index for index in range(start + 1, len(lines)) if lines[index].startswith("## ")), len(lines))
    return lines[: start + 1], lines[start + 1 : end], lines[end:]


def parse_unreleased(body: Iterable[str]) -> dict[str, list[str]]:
    groups: dict[str, list[str]] = {category: [] for category in CATEGORIES}
    current: str | None = None
    for line in body:
        if not line.strip():
            continue
        if line.startswith("### "):
            title = line.removeprefix("### ").strip()
            if title.lower() not in CATEGORIES or title != title.capitalize():
                raise ChangelogError(f"{CHANGELOG}: unknown heading {line!r} under {UNRELEASED}")
            current = title.lower()
        elif current is None:
            raise ChangelogError(f"{CHANGELOG}: {line!r} under {UNRELEASED} is not under a ### category heading")
        else:
            groups[current].append(line.rstrip())
    return groups


def render_release(version: str, date: str, groups: Mapping[str, Sequence[str]]) -> list[str]:
    lines = [f"## [{version}] - {date}"]
    for category in CATEGORIES:
        if groups.get(category):
            lines += ["", f"### {category.capitalize()}", "", *groups[category]]
    return lines


def assemble(changelog: str, fragments: Sequence[Fragment], version: str, date: str) -> str:
    if not VERSION.match(version):
        raise ChangelogError(f"the version must be X.Y.Z, not {version!r}")
    if not DATE.match(date):
        raise ChangelogError(f"the date must be YYYY-MM-DD, not {date!r}")
    if f"\n## [{version}]" in changelog:
        raise ChangelogError(f"{CHANGELOG} already has a section for {version}")
    head, body, rest = split_unreleased(changelog)
    groups = parse_unreleased(body)
    for fragment in sorted(fragments, key=lambda item: item.name):
        groups[fragment.category].extend(fragment.lines)
    if not any(groups.values()):
        raise ChangelogError(f"nothing to release: {FRAGMENTS_DIR} has no fragments and {UNRELEASED} is empty")
    tail = ["", *rest] if rest else []
    return "\n".join([*head, "", *render_release(version, date, groups), *tail]) + "\n"


def release(root: Path, version: str, date: str) -> list[Path]:
    directory = root / FRAGMENTS_DIR
    changelog = root / CHANGELOG
    fragments = read_fragments(directory)
    changelog.write_text(assemble(changelog.read_text(encoding="utf-8"), fragments, version, date), encoding="utf-8")
    consumed = [directory / fragment.name for fragment in fragments]
    for path in consumed:
        path.unlink()
    return consumed


def release_notes(changelog: str, version: str) -> str:
    lines = changelog.splitlines()
    prefix = f"## [{version}] - "
    start = next((index for index, line in enumerate(lines) if line.startswith(prefix)), None)
    if start is None:
        raise ChangelogError(f"{CHANGELOG} has no {prefix}YYYY-MM-DD section")
    end = next((index for index in range(start + 1, len(lines)) if lines[index].startswith("## ")), len(lines))
    notes = "\n".join(lines[start + 1 : end]).strip()
    if not notes:
        raise ChangelogError(f"the {version} section of {CHANGELOG} is empty")
    return notes + "\n"


def verify_release(root: Path, version: str) -> str:
    pending = pending_fragment_paths(root / FRAGMENTS_DIR)
    if pending:
        names = ", ".join(path.name for path in pending)
        raise ChangelogError(f"{FRAGMENTS_DIR} still has fragments not released: {names}. Run scripts/release.sh {version} to collect them.")
    return release_notes((root / CHANGELOG).read_text(encoding="utf-8"), version)


def is_fragment(path: str) -> bool:
    return path.startswith(f"{FRAGMENTS_DIR}/") and path != f"{FRAGMENTS_DIR}/{FRAGMENTS_README}"


def is_release_change(changes: Sequence[Change]) -> bool:
    paths = {change.path for change in changes}
    return {CHANGELOG, "pyproject.toml"} <= paths and all(
        change.path in {CHANGELOG, *RELEASE_FILES} or (is_fragment(change.path) and change.status == "D") for change in changes
    )


def release_problems(changes: Sequence[Change], read_head: Callable[[str], str], read_base: Callable[[str], str]) -> list[str]:
    head_changelog = read_head(CHANGELOG)
    version = tomllib.loads(read_head("pyproject.toml"))["project"]["version"]
    heading = f"\n## [{version}] - "
    if heading not in head_changelog or heading in read_base(CHANGELOG):
        return [f"a release must add a ## [{version}] - YYYY-MM-DD section to {CHANGELOG}, as scripts/release.sh does"]
    released = {line.rstrip() for line in head_changelog.splitlines()}
    problems: list[str] = []
    if any(parse_unreleased(split_unreleased(head_changelog)[1]).values()):
        problems.append(f"a release must move every entry under {UNRELEASED} into the {version} section")
    for change in changes:
        if change.status != "D" or not is_fragment(change.path):
            continue
        missing = [line for line in read_base(change.path).strip().splitlines() if line.strip() and line.rstrip() not in released]
        if missing:
            problems.append(f"{change.path} was deleted but its entries are not in {CHANGELOG}: {missing[0]!r}")
    return problems


def check_changes(changes: Sequence[Change], read_head: Callable[[str], str], read_base: Callable[[str], str]) -> list[str]:
    if is_release_change(changes):
        try:
            return release_problems(changes, read_head, read_base)
        except ChangelogError as error:
            return [str(error)]
    problems: list[str] = []
    for change in changes:
        if is_fragment(change.path) and change.status in {"A", "M"}:
            problems += fragment_problems(change.path.removeprefix(f"{FRAGMENTS_DIR}/"), read_head(change.path))
    if any(change.path == CHANGELOG for change in changes):
        problems.append(f"{CHANGELOG} is edited directly. Only a release changes it, by collecting the fragments in {FRAGMENTS_DIR}.")
    if not any(is_fragment(change.path) and change.status == "A" for change in changes):
        problems.append(f"this pull request adds no changelog fragment in {FRAGMENTS_DIR}.")
    if problems:
        problems.append(HOW_TO)
    return problems


def git(root: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=root, check=True, capture_output=True, text=True).stdout


def git_changes(root: Path, base: str) -> list[Change]:
    output = git(root, "diff", "--name-status", "--no-renames", base, "HEAD")
    changes: list[Change] = []
    for line in output.splitlines():
        status, path = line.split("\t", 1)
        changes.append(Change("M" if status[0] == "T" else status[0], path))
    return changes


def check(root: Path, base: str) -> list[str]:
    merge_base = git(root, "merge-base", base, "HEAD").strip()
    return check_changes(
        git_changes(root, merge_base),
        lambda path: (root / path).read_text(encoding="utf-8", errors="replace"),
        lambda path: git(root, "show", f"{merge_base}:{path}"),
    )


def parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=f"Changelog fragments in {FRAGMENTS_DIR} and their release into {CHANGELOG}.")
    parser.add_argument("--root", type=Path, default=ROOT, help="repository root")
    commands = parser.add_subparsers(dest="command", required=True)
    check_parser = commands.add_parser("check", help="check that the changes since BASE add a valid fragment and leave CHANGELOG.md alone")
    check_parser.add_argument("--base", default="origin/main", help="the branch or commit the pull request is compared to")
    release_parser = commands.add_parser("release", help="collect the fragments under a new version in CHANGELOG.md and delete them")
    release_parser.add_argument("version")
    release_parser.add_argument("--date", default=datetime.datetime.now(datetime.UTC).date().isoformat())
    notes_parser = commands.add_parser("notes", help="print the notes of a released version")
    notes_parser.add_argument("version")
    verify_parser = commands.add_parser("verify-release", help="check that a version is in CHANGELOG.md and no fragment is pending")
    verify_parser.add_argument("version")
    return parser.parse_args(argv)


def run(arguments: argparse.Namespace) -> str:
    root: Path = arguments.root
    command: str = arguments.command
    if command == "check":
        problems = check(root, arguments.base)
        if problems:
            raise ChangelogError("\n".join(problems))
        return "changelog fragment ok\n"
    if command == "release":
        consumed = release(root, arguments.version, arguments.date)
        return "".join(f"collected {FRAGMENTS_DIR}/{path.name}\n" for path in consumed) + f"{CHANGELOG} has the {arguments.version} section\n"
    if command == "notes":
        return release_notes((root / CHANGELOG).read_text(encoding="utf-8"), arguments.version)
    verify_release(root, arguments.version)
    return f"{CHANGELOG} has the {arguments.version} section and no fragment is pending\n"


def main(argv: Sequence[str] | None = None) -> int:
    try:
        sys.stdout.write(run(parse_args(argv)))
    except ChangelogError as error:
        sys.stderr.write(f"error: {error}\n")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
