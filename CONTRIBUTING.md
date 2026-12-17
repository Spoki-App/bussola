# Contributing

Thanks for helping with bussola. Bug reports, ideas and pull requests are welcome. For a larger change, open an issue first so we can agree on the approach.

## Principles

Every change should keep bussola:

- **Local:** your code never leaves your machine. Network access is `git fetch` and `gh`, and only when the user asks for it or has a pull request review open. The one exception is the daily update check against PyPI, which sends nothing about the user and can be turned off; the release notes it shows are loaded from GitHub only when the user opens them.
- **Content-based:** approvals and threads follow code by its content, not by commit or line number.
- **Quiet:** nothing is written to the repository, its branches or GitHub without an explicit action.
- **Small:** few dependencies, one process, one SQLite file.

If a change trades one of these for something else, say so in the pull request.

## Layout

| Path | What |
|---|---|
| `src/bussola/cli.py`, `app.py` | Command line and the FastAPI app |
| `src/bussola/units/` | Splitting files into units: tree-sitter extractors, normalization, hashing |
| `src/bussola/review/` | Revisions, unit states, approvals, threads and their anchoring |
| `src/bussola/navigation/` | Go to definition and usages: the tree-sitter symbol index and the optional language servers |
| `src/bussola/forge/` | GitHub through `gh`: pull requests, importing and sending comments |
| `src/bussola/git/` | Running `git` safely |
| `src/bussola/ai/` | AI providers (Claude Code CLI, Anthropic API, OpenAI-compatible), their configuration, schema-checked calls, cache and batches |
| `src/bussola/storage/` | SQLAlchemy models, repositories and Alembic migrations |
| `src/bussola/api/` | HTTP routes and schemas |
| `frontend/` | React UI, built into `src/bussola/static/` |
| `redirect/` | The static page on `bussola.spoki.com` that turns `https://bussola.spoki.com/<path>` into `bussola://<path>`, deployed to GitHub Pages |
| `changelog.d/` | One changelog fragment per pull request, collected into `CHANGELOG.md` at release |
| `scripts/` | `release.sh` and `changelog.py`, which checks and collects the changelog fragments |
| `tests/` | Backend tests; `tests/fakegh` is the fake `gh` used by the GitHub tests, `tests/fakelsp` the fake language server, `tests/fakeclaude` the fake `claude` used by the AI tests |
| `docs/design.md` | The rules behind units, approvals, threads and GitHub sync |

## Setup

You need Python 3.12+, [uv](https://docs.astral.sh/uv/), git and Node.js 22.12+ (`frontend/.nvmrc` pins 24).

```bash
uv sync
npm --prefix frontend ci
uv run bussola serve --no-open
npm --prefix frontend run dev
```

The Vite dev server proxies `/api` to `127.0.0.1:8765`. To get the session cookie on the Vite origin, open `http://localhost:5173/api/health?token=<token>` once, using the token printed by `bussola serve` (set `BUSSOLA_TOKEN` to keep the same token across restarts, and `BUSSOLA_DATA_DIR` to keep development data apart from your own reviews).

## Checks

Run these before opening a pull request; CI runs the same ones.

```bash
uv run ruff format --check . && uv run ruff check . && uv run basedpyright && uv run pytest
python3 scripts/changelog.py check --base origin/main
npm --prefix frontend run lint && npm --prefix frontend run typecheck && npm --prefix frontend test && node --test 'redirect/*.test.js'
npm --prefix frontend run build && npm --prefix frontend run e2e
```

The Playwright smoke test needs a browser once: `npx --prefix frontend playwright install chromium`. The GitHub tests use a fake `gh` from `tests/fakegh` and make no network calls. The AI tests use a fake provider, a fake `claude` from `tests/fakeclaude` and a local HTTP stub; none calls a real model or needs a key.

## Database migrations

Migrations live in `src/bussola/storage/migrations` and run automatically at startup. After changing `src/bussola/storage/models.py`:

```bash
uv run alembic -c alembic.ini upgrade head
uv run alembic -c alembic.ini revision --autogenerate -m "describe the change"
rm dev.db
```

## Style

- Match the code around your change: naming, structure and the small-function style.
- Prefer self-explanatory names over comments.
- Every behaviour change comes with a test. Backend tests go through the HTTP API where possible (`tests/apiclient.py`).
- Update the [README](README.md) or [docs/GUIDE.md](docs/GUIDE.md) when user-visible behaviour changes, and [docs/design.md](docs/design.md) when the rules behind it change.
- Add a changelog fragment, `changelog.d/<short-slug>.<category>.md` with `<category>` one of `added`, `changed`, `deprecated`, `removed`, `fixed` or `security`, holding your entry as a Markdown list item, such as `- **Bulk approve:** approve the selected units in one step.` Do not edit [CHANGELOG.md](CHANGELOG.md): a release collects the fragments into it. CI fails a pull request without a valid fragment or with an edit to `CHANGELOG.md`. The format is in [changelog.d/README.md](changelog.d/README.md).
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org) (`feat:`, `fix:`, `perf:`, `refactor:`, `docs:`, `test:`, `chore:`).
- English, short sentences, and no em dash characters (a test checks).

## Releases (maintainers)

`scripts/release.sh X.Y.Z` on a clean `main` collects the changelog with `scripts/changelog.py release X.Y.Z`: the entries under `## [Unreleased]`, if any, and every fragment in `changelog.d/` go under `## [X.Y.Z] - <date>`, grouped as Added, Changed, Deprecated, Removed, Fixed and Security, and the fragments are deleted. It then sets the package version, commits, tags `vX.Y.Z` and pushes. To release through a pull request instead, run `python3 scripts/changelog.py release X.Y.Z` and `uv version X.Y.Z` on a branch: the changelog check accepts a pull request that only changes `CHANGELOG.md`, `pyproject.toml` and `uv.lock` and deletes the fragments it collected; tag its merge commit `vX.Y.Z`. The Release workflow refuses a tag whose commit still has fragments in `changelog.d/` or no section for its version, then builds the UI and the package, publishes it to PyPI and creates the GitHub release with the notes of that section.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
