# Changelog fragments

Every pull request adds its line for [CHANGELOG.md](../CHANGELOG.md) as a file in this folder instead of editing `CHANGELOG.md`, so pull requests open at the same time never conflict on it. A release collects the files under the new version and deletes them.

## Name

`changelog.d/<short-slug>.<category>.md`

- `<short-slug>`: lowercase letters, digits and hyphens, unique to the change, such as `bulk-approve` or `signed-out-bar`.
- `<category>`: one of the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) sections, `added`, `changed`, `deprecated`, `removed`, `fixed` or `security`.

A change that belongs to two sections gets two files with the same slug, such as `tabs.added.md` and `tabs.fixed.md`.

## Content

One or more Markdown list items, written for users in the style of `CHANGELOG.md`. Each starts with `- `; a long item can go on over indented lines. No headings and no blank lines.

`changelog.d/bulk-approve.added.md`:

```markdown
- **Bulk approve:** tick units and files, then approve them all in one step ([#123](https://github.com/Spoki-App/bussola/issues/123)).
```

## Checks

CI fails a pull request that adds no valid fragment, or that edits `CHANGELOG.md`. Run the same check locally against `main`:

```bash
python3 scripts/changelog.py check --base origin/main
```

## Release

`scripts/release.sh X.Y.Z` runs `python3 scripts/changelog.py release X.Y.Z`, which moves the entries already under `## [Unreleased]` and every fragment here under `## [X.Y.Z] - <date>`, grouped by section in the order Added, Changed, Deprecated, Removed, Fixed, Security, fragments sorted by file name, and deletes the fragments. The Release workflow refuses a tag whose commit still has fragments here and publishes the notes of that section as the GitHub release.
