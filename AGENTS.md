# Agent instructions

Rules for coding agents working on bussola. The full guide is [CONTRIBUTING.md](CONTRIBUTING.md); this file only lists what agents keep getting wrong.

## Changelog fragment (CI enforces it)

Every pull request adds a fragment. CI fails a pull request without a valid one.

- Path: `changelog.d/<short-slug>.<category>.md`, for example `changelog.d/stacked-pull-request-tabs.added.md`.
- `<short-slug>`: lowercase letters, digits and hyphens, unique to the change.
- `<category>`: one of `added`, `changed`, `deprecated`, `removed`, `fixed`, `security`. A change in two sections gets two files with the same slug.
- Content: one or more Markdown list items written for users, each starting with `- `. No headings, no blank lines.

```markdown
- **Bulk approve:** tick units and files, then approve them all in one step.
```

Never edit `CHANGELOG.md`: a release collects the fragments into it. Check before pushing:

```bash
python3 scripts/changelog.py check --base origin/main
```

The format is in [changelog.d/README.md](changelog.d/README.md).

## Checks before opening a pull request

The same commands CI runs (`.github/workflows/ci.yml`). Setup: `uv sync` and `npm --prefix frontend ci`.

Backend:

```bash
uv run ruff format --check . && uv run ruff check . && uv run basedpyright && uv run pytest
```

Frontend and redirect page:

```bash
npm --prefix frontend run lint && npm --prefix frontend run typecheck && npm --prefix frontend test && node --test 'redirect/*.test.js'
```

Playwright, when the UI or the API it uses changes (needs `npx --prefix frontend playwright install chromium` once):

```bash
npm --prefix frontend run build && npm --prefix frontend run e2e
```

Tests never call the network or a real model: they use the fakes in `tests/fakegh`, `tests/fakelsp` and `tests/fakeclaude`.

## Code

- Match the code around the change. Self-explanatory names instead of comments.
- Every behaviour change comes with a test. Backend tests go through the HTTP API where possible (`tests/apiclient.py`).
- After changing `src/bussola/storage/models.py`, add an Alembic migration as described in CONTRIBUTING.md.
- No em dash character anywhere: `tests/test_repo.py` fails on one in any tracked file.

## Docs

- Update [docs/GUIDE.md](docs/GUIDE.md) when user-visible behaviour changes, and the [README](README.md) if it describes that behaviour.
- Update [docs/design.md](docs/design.md) when the rules behind units, approvals, threads or GitHub sync change.

## Commits and pull requests

- Commit messages and pull request titles follow Conventional Commits (`feat:`, `fix:`, `perf:`, `refactor:`, `docs:`, `test:`, `chore:`).
- The base branch is `main`.
- Keep the description short and about why the change is needed; the diff shows what. Fill in the headings of `.github/pull_request_template.md`.
