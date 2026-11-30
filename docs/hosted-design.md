# Hosted mode design

bussola runs on one machine today: `bussola serve` binds to 127.0.0.1, guards the API with a per-launch token cookie, reads local clones, calls GitHub through the local `gh` login, takes the reviewer from `git config` and keeps everything in one SQLite file. Hosted mode lets a team use bussola from the browser: each person signs in with GitHub and reviews pull requests with their own identity and permissions. This note decides how. [hosting.md](hosting.md) says how to run it.

## Entry point

`bussola serve --hosted` starts the same FastAPI app with a `HostedSettings` object read from environment variables. Without `--hosted` nothing below is active and no new setting is read, so local mode stays as it is.

| Variable | Meaning |
| --- | --- |
| `BUSSOLA_PUBLIC_URL` | The https address users open, for example `https://bussola.example.com`. Gives the allowed host, the OAuth callback and the expected `Origin`. |
| `BUSSOLA_GITHUB_CLIENT_ID`, `BUSSOLA_GITHUB_CLIENT_SECRET` | The GitHub App (or OAuth App) used for sign-in. |
| `BUSSOLA_SECRET_KEY` | At least 32 random bytes (base64). Encrypts GitHub tokens at rest. |
| `BUSSOLA_ALLOWED_ORGS`, `BUSSOLA_ALLOWED_USERS` | Who may sign in: members of these organizations or these logins. At least one is required, so a public URL does not hand the server's AI key to anyone with a GitHub account. |
| `BUSSOLA_DATA_DIR` | Database, clones and attachments (a persistent volume). |
| `BUSSOLA_CONFIG_DIR` | Server AI configuration (`config.toml`), as in local mode. |

The process binds to `0.0.0.0` behind a TLS-terminating proxy, runs one uvicorn worker and does blocking work in the thread pool, as today.

## Login and GitHub access

- Sign-in uses the GitHub web flow (`/login/oauth/authorize`, `/login/oauth/access_token`) with `state` and PKCE, both kept in a short-lived signed cookie. The same code serves a GitHub App (recommended: user tokens expire after 8 hours, come with a refresh token and only reach repositories where the app is installed) and an OAuth App (scope `repo read:org`, tokens do not expire).
- After the callback the server reads `GET /user`, checks the allowlist (`GET /user/memberships/orgs/{org}` must be `active`), stores the user and starts a session.
- Tokens are stored server-side only, encrypted with AES-GCM under a key derived from `BUSSOLA_SECRET_KEY`. A token close to expiry is refreshed with its refresh token; a failed refresh ends the session and the user signs in again.
- Every GitHub call runs with the signed-in user's token: the app builds a `GitHubAdapter` per request with that token. The adapter keeps using `gh`, with `GH_TOKEN` set to the user's token and `GH_CONFIG_DIR` pointing at an empty folder, so the server's own `gh` login, if any, is never used. There is no shared PAT, so private repository access, comment authorship, viewed files and merges follow the user.
- **Sign out** deletes the server session and the stored tokens. Sessions last at most 7 days.

## Repositories

- **One clone per repository, shared by users**, under `DATA_DIR/workspace/github.com/<owner>/<name>`, made with `git clone --no-checkout` (bussola reads objects, not a work tree). Per-user clones would multiply disk and parsing work for no gain, because every read is already scoped by the access check below.
- Clone and fetch run with the requesting user's token, passed to git through `GIT_CONFIG_COUNT` environment variables as an `http.extraHeader`. The token never lands in `.git/config`, on the command line or in the remote URL. A user who cannot read the repository cannot fetch into it.
- Clone, fetch and ref updates of one repository run under a per-repository lock; reads (`cat-file`, `show`, `grep`) run without it, as today. One process means an in-process lock is enough; git's own lock files guard the rest.
- **Access check:** every API route that reaches a repository, a review or anything inside one (all go through the `RepoDep` and `ContextDep` dependencies) checks `GET /repos/{owner}/{name}` with the user's token, cached for 5 minutes per user and repository. A user without access gets 404, the same as a review that does not exist, even if another user already cloned the repository. The repository list only shows repositories the user can read.
- The only way to add a repository is opening a pull request link (`/api/pulls/open`) of a github.com repository. Registering a path, the folder browser and the repository scan are not available.
- **Disk:** clones are kept while reviews point at them. No automatic pruning in this version; [hosting.md](hosting.md) explains how to watch the volume. Pruning idle clones with a lazy re-clone is a possible follow-up.

## Storage

- SQLite in the data dir is enough for one process with WAL and the existing busy timeout. Postgres is not needed now: the sqlite-specific upserts in `storage/repositories.py` would have to change first, and only running several instances would need it.
- New tables: `users` (GitHub id, login, name, reviewer, encrypted access and refresh tokens, expiry) and `sessions` (SHA-256 of the session id, user, created and expiry times). A leaked database gives neither usable sessions nor tokens without the secret key.
- **The reviewer comes from the GitHub account**: `<login>@users.noreply.github.com`, the same identity bussola already gives GitHub authors when it imports a conversation, so a user's own GitHub comments show as theirs.
- **Per user:** approvals, line approvals and review sessions (already keyed by reviewer), AI chat (a new `reviewer_id` column on `ai_chat_messages`, empty for existing local rows) and draft comments: a comment that is neither published to GitHub nor written by the AI is only shown to its author.
- **Shared:** repositories and clones, reviews, revisions and unit snapshots, parsed blobs, the AI result cache, AI descriptions, AI review runs and findings, and the imported GitHub conversation. Any user can publish an AI finding, under their own name.

## AI providers

- Hosted mode reads the AI configuration from the server's `config.toml` and the API key from the environment variable it names. The Claude Code CLI provider is refused in hosted mode.
- The AI settings are read-only from the browser in hosted mode: changing the provider, model or endpoint would let a user send the server key to another endpoint. Prompts and per-operation routes are changed in `config.toml` by whoever runs the server.
- No key reaches the browser, as today. Users cannot bring their own key in this version; a per-user encrypted key is a possible follow-up.

## Security

- **Session cookie:** `__Host-bussola_session`, `Secure`, `HttpOnly`, `SameSite=Lax`, a random 256-bit id. `Lax` lets the GitHub callback carry the login cookie and still keeps cross-site POSTs out.
- **CSRF:** every non-GET API request must carry an `Origin` (or, failing that, `Referer`) equal to `BUSSOLA_PUBLIC_URL`, on top of `SameSite`.
- **Allowed hosts:** only the host of `BUSSOLA_PUBLIC_URL`; health checks from the proxy use `/api/health`, which needs no session.
- **Unauthenticated requests:** API calls get 401 with code `login_required` and the page sends the browser to sign in; `/api/health` and `/auth/*` are open.
- **No local file access outside the data dir:** in hosted mode bussola does not register paths, browse folders, open URLs on the server, read installed library files, start language servers (navigation uses tree-sitter only) or read editor themes from the server's disk.
- Response headers add `X-Content-Type-Options`, `Referrer-Policy` and `X-Frame-Options`.

## Frontend

`GET /api/me` also returns the mode and the GitHub login. In hosted mode the home page shows the pull request link field and the user's reviews instead of the folder picker, the header shows the user with **Sign out**, and a 401 `login_required` sends the browser to `/auth/login`.

## Local mode

`bussola serve` without `--hosted` keeps the token cookie, the local clones, `gh`, `git config` and the editable AI settings, with no new required configuration. The new columns are nullable and the new tables stay empty.

## Packaging

A `Dockerfile` builds the frontend, installs bussola with git and `gh`, runs `bussola serve --hosted` and keeps `/data` as a volume. The encryption dependency (`cryptography`) is an optional extra, `bussola[hosted]`, so a local install does not need it.
