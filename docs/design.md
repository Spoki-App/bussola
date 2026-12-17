# Design notes

How bussola works under the hood. The [README](../README.md), [features](FEATURES.md) and [guide](GUIDE.md) describe what it does from the user's side; this file covers the rules behind it.

## Units

A review compares a head ref with a base ref through their merge base, like a pull request. Every changed file is split into units:

| Kind | What it covers |
|---|---|
| `function` | A top-level function, with its decorators and leading comments |
| `method` | A function inside a class (or, in Go, a function with a receiver) |
| `class` | A class body without its methods |
| `type` | A TypeScript interface or type alias, or a Go type |
| `module` | Everything in a parsed file that is not inside another unit |
| `file` | A whole file of a language that is not parsed, or of a path in `file_level` |

Python, TypeScript, TSX, JavaScript and Go are parsed with tree-sitter. A file that does not parse falls back to a `file` unit.

A unit is identified by `(path, kind, qualified_name)`. Its content hash is computed on its text with trailing spaces removed, line endings normalized to LF and its own name replaced by a placeholder, so renaming a function with an unchanged body keeps its hash. Repeated names in one file get a positional suffix (`init`, `init#2`).

### Go

Go has no classes, so units map as follows:

- `func Name` is a `function` unit named `Name`.
- `func (r *T) Name` is a `method` unit named `T.Name`: pointers, parentheses and type parameters of the receiver are dropped, so `*Stack[T]` gives `Stack`.
- Each type (struct, interface, alias or named type) is a `type` unit. In a grouped `type ( ... )` block each type is its own unit, and the `type (` and `)` lines stay in the module unit.
- Everything else (package clause, imports, variables, constants) is module-level code.

Methods are declared outside their type, so the UI groups them: a method card is shown under the card of its type when the type is in the same file, or under a stand-in card ("only its methods changed here") otherwise. This only changes the layout.

## Revisions

A refresh resolves the head, base and merge base commits. When any of them changed, it records a new **revision** with a snapshot of every changed unit (base and head text, hashes and line mapping). Snapshots are never changed afterwards, so any earlier state of the review can be shown again.

Each revision also stores a signature of the unit rules it was built with: the extractors with their versions and the `file_level` globs. When a refresh finds the same commits but a different signature, for example after an upgrade that adds a language, it recomputes the units. A new revision is recorded only if they differ; otherwise the stored signature is updated.

## Approvals

An approval is tied to a unit key and to the head hash it was given for, not to a commit. A unit is `approved` when an active approval matches its current head hash. A unit whose content moved to another key, which no longer exists, keeps its approval as `approved (moved)`. A unit approved with an older hash is `changed`, and its diff defaults to approved-to-current.

### Approving selected lines

Functions, methods, classes and types are approved as a whole. `module` units and `file` units can also be approved one selection at a time.

For a unit with base text `B` and head text `H`, the line diff between `B` and `H` produces **changed rows**: lines added in head (`side = head`) and lines removed from base (`side = base`). Unchanged lines need no review. Each changed row has a content identity:

```
row_hash = sha256(side, normalized line, previous line, next line, occurrence)
```

- `normalized line` has trailing spaces removed and LF line endings; leading indentation is kept.
- `previous line` and `next line` are the neighbouring lines on the same side, so a row approved in one place does not count as approved somewhere else.
- `occurrence` separates rows that are identical in all of the above (0, 1, 2, ... in file order).

Anything that edits a row or its immediate neighbours produces a new identity, so the row needs review again.

The API receives a selection as line ranges on each side. The backend resolves the changed rows inside them and stores one `row_approvals` record per row, grouped by a `selection_id`. Revoking works per selection or per row. Nothing is deleted: revoked approvals keep a `revoked_at`.

A unit is `partial` when no whole-unit approval matches and some, but not all, of its changed rows are approved. It is `approved` when every changed row is. `partial` counts as still to review.

```
POST   /reviews/{review_id}/approvals          {unit_id, head_range?: [start, end], base_range?: [start, end]}
DELETE /reviews/{review_id}/row-approvals/{selection_id}
```

### Bulk approval and revocation

Selected units and whole files are approved or revoked in one request and one transaction: if any unit id is not in the revision, or a path has no changed units there, nothing changes. `revision_id` defaults to the latest revision, and unit ids of another revision are refused, so a stale page cannot act on units it no longer shows.

- **Approve** adds an approval for every target unit whose state is not `approved` or `approved (moved)`, the same rule as approving a file. A `removed` unit is approved, which confirms its removal. A moved unit keeps its moved approval: approving it under its new name stays a single-unit action.
- **Revoke** looks only at the current reviewer's approvals. For every target unit that is `approved` or `partial`, it revokes the whole-unit approval that matches the unit's current head hash and every active row approval with the unit's key, so it needs no diff. A `changed` unit keeps its approval of the earlier version, which its approved-to-current diff starts from, and a moved unit keeps the approval it borrows from its old key.

Both answers list the unit ids acted on and the ones skipped.

```
POST /reviews/{review_id}/approvals/bulk           {revision_id?, unit_ids?: [id], paths?: [path]}
POST /reviews/{review_id}/approvals/bulk-revoke    {revision_id?, unit_ids?: [id], paths?: [path]}
```

## Threads

A thread has a scope: `review` (the whole review), `file` or `unit`. As on GitHub, only `file` and `unit` threads can be resolved and count as open: a `review` thread is part of the conversation, like a pull request comment or a review summary, and resolving it is refused. A unit thread stores its unit key, side, first line offset inside the unit, the selected lines and three lines of context on each side.

At each refresh every unit thread, open or resolved, gets an anchor on the latest revision:

1. If its unit is unchanged, it keeps its offset.
2. If its unit changed, the selected line is searched in the new text; among several matches, the one whose surrounding lines match the stored context best wins, then the one closest to the old offset.
3. If its unit key is gone but a unit with the same hash exists (a rename or a move), it follows that unit.
4. Otherwise the line is searched in the other units of the same file, which covers a whole-file unit later split into functions.
5. If none of these finds the line, the thread is `outdated` and shows the original snippet. Its anchor still names the unit with its last unit key when the latest revision has one, so the conversation panel can go to it.

## Moved code

Moves are found per revision, on the base to head diff of every unit. Each run of changed rows of a unit is a hunk; its removed lines form a removed block and its added lines an added block. Units longer than 2,000 lines on either side, such as lockfiles and generated files, are skipped. Blank lines and nested unit placeholders are left out, and a block needs at least three significant lines (four or more letters, digits or underscores).

A removed block is compared with the added blocks that share at least one significant line, ignoring spaces, except the added block of its own hunk, which is an edit in place. A line found in more than 50 added blocks, such as a common assertion, is too common to say where code went and does not count. Of the rest, a block is compared with at most the 20 added blocks that share the most lines with it, so a large pull request stays fast. Lines are aligned in order: equal lines count fully, and in a run of replaced lines each pair counts by its character similarity when it is at least 0.6. The match covers the lines from the first to the last aligned pair on each side, and its similarity is the shared characters over all the characters of both spans. A match needs a similarity of at least 0.8, three aligned significant lines and 60 aligned characters. It is identical when both spans have the same lines once trimmed.

Matches are taken from the largest down, and a line already part of a match is never matched again, so a block split into two new functions gives two matches and a block copied twice gives one.

```
GET  /reviews/{review_id}/moves?revision_id=
POST /reviews/{review_id}/compare    {left: {unit_id, side, line_offset, line_count} | pasted: text, right: {...}}
```

`compare` diffs any two ranges of unit lines with the same line matching as unit diffs, and says whether they are identical by the same rule. Instead of `left` it can take `pasted`, code copied to the clipboard (at most 200,000 characters): its lines are numbered from 1, its common indentation is replaced by the smallest indentation of the right range, the unified diff names it `clipboard`, and `left` is null in the answer.

## GitHub

bussola talks to GitHub only through the `gh` CLI, run with an argument list. Authentication is whatever `gh auth login` set up, and bussola never stores a token. If `gh` is missing or not authenticated, the UI says how to fix it and the rest keeps working.

### Pull request reviews

```
GET    /repos/{repo_id}/pulls                  open pull requests and the review already linked to each
POST   /repos/{repo_id}/pulls/{number}/review  fetch the pull request and start (or reuse) its review
POST   /repos/{repo_id}/pulls/sync             fetch every linked open pull request and refresh its review
POST   /pulls/open                             {url} -> the pull request review
```

- **Listing:** one GraphQL query returns the open pull requests with their comment count and the number of unresolved review threads, which `gh pr list` cannot report. A pull request with more than 100 review threads gets one more paginated query for the rest of its threads, so its counts are complete; the others cost nothing extra.
- **Fetching:** `git fetch --no-tags <remote> +refs/pull/<n>/head:refs/bussola/pull/<n> +refs/heads/<base>:refs/remotes/<remote>/<base>`. The review compares `refs/bussola/pull/<n>` with `<remote>/<base>`, so the user's branches are never modified. The base branch name from GitHub is checked with `git check-ref-format --branch` before use. When GitHub has no `refs/pull/<n>/head` and the pull request is not from a fork, `refs/heads/<head branch>` is fetched into `refs/bussola/pull-branch/<n>` instead, after the same branch name check, and copied to `refs/bussola/pull/<n>` only when its commit equals the head SHA GitHub reports. A fork pull request without that ref, a missing head branch or a different commit is reported as a missing head ref with a hint to push a new commit and retry.
- **Linking:** table `forge_links` ties a review to its pull request and keeps its title, author, URL, state, description and last sync time.
- **Opening from a link:** `https://github.com/<owner>/<repository>/pull/<number>` (scheme optional, any suffix ignored). Registered repositories are checked first, then the repositories found by the home folder scan; a repository matches when any of its remotes points to `<owner>/<repository>`.

### Importing comments

`forge/github_conversation.py` reads the conversation. The first read of a pull request is a full one: one GraphQL query returns the pull request head and the first 100 conversation comments, review summaries and review threads (path, line, start line, side, resolved state, first 100 comments). A list with another page is read to the end with its own query (`--paginate --slurp`, from the `endCursor` of the first page), and a thread with more than 100 comments with `node(id:)` on that thread. A small pull request is still one call.

Each read leaves a watermark, stored as JSON in `forge_links.conversation_cursor`: for conversation comments and review summaries the cursor of the last item read and how many items come up to it, for each review thread the cursor of its last comment and its comment count, the time of the read and the time of the last full read. Later reads start from it:

- **New conversation comments and review summaries:** the first page is asked `after:` the stored cursor, so only what came later is read. If the count up to the cursor plus what came after it differs from GitHub's `totalCount`, something before the cursor was deleted or appeared late (a pending review of someone else, submitted after the last read, keeps its place in the list); that list alone is read again in full. The cursor never moves past a pending review of the current user, so its summary is read again until it is submitted.
- **Review threads:** every read lists all threads without their comments (id, resolved state, place, comment count, id of the first comment), which is what keeps the resolved state current. A thread that is new, or has more comments than recorded, has its comments read `after:` its stored cursor, 50 threads per query. If a recorded thread is gone, has fewer comments, or the comments read do not add up to its count, every thread is read again in full.
- **Edits:** GraphQL cannot ask for comments edited since a time, so the REST lists of conversation comments and review comments are asked with `since` (5 minutes before the previous read, against clock skew), which returns what was created or edited since then; only comments bussola already knows are followed. An edit to a review summary is followed at the next full read.
- **Full reads again:** once an hour, when the watermark cannot be read, when the review is linked to another pull request, and after bussola sends comments (a reply sent and deleted on GitHub before the next read would not change any count).

- **Mapping:** a review thread becomes a unit thread on the same lines when the pull request head equals the reviewed head and the lines fall inside a changed unit; otherwise it becomes a file thread. A file thread with a line is placed on its line at a later import, once the reviewed head catches up. Conversation comments and non-empty review summaries become review threads.
- **Identity:** every imported comment is recorded in `published_comments` with its GitHub id, so nothing is imported twice and nothing imported is sent back.
- **Authors:** the GitHub user running `gh` maps to the current reviewer; others become reviewers named after their login.
- **Edits:** `published_comments.remote_body_hash` records the GitHub body last seen. When it changes and the local comment was not edited since it was last sent or imported, the local comment takes GitHub's body.
- **Deletions:** after an import, a comment recorded in `published_comments` with a GitHub id that is missing from what GitHub returned gets `deleted_at`, and so does its thread when no live comment is left; each counts as a change. A comment with no GitHub id (written only in bussola, or sent in a part GitHub did not confirm) is never touched, so a local reply survives the GitHub comment it answers. Nothing is deleted from a list that was not read in full in that sync: conversation comments, review summaries and review threads are checked apart, so a read that only looked after the watermark deletes nothing, and a deletion is found when the counts above send that list to a full read. A comment sent after the conversation was read, or recorded under the URL of another pull request (the review was linked to a new one), is kept.
- **Resolution:** the resolved state follows GitHub at every import. Resolving or reopening a thread that is on GitHub runs the matching GraphQL mutation; if it fails, the local status is not changed.
- **Automatic sync:** while a pull request review is open and visible, the page calls `POST /reviews/{review_id}/forge/sync` every 3 minutes and when the page regains focus (at most once a minute). It never fetches commits; it reports when the pull request head differs from the reviewed head.
- **Events:** the page opens `GET /pulls/events?review=1&review=2`, a stream of server-sent events, for the reviews in its tabs; closing it is what stops listening. For each pull request the server runs `gh event listen` (`forge/event_listener.py`), shared between streams, kept 10 seconds after the last one leaves and limited to 8. An event carries no details and can be repeated, so any event runs the same sync as above, once per burst, and the result is sent to the page. Events missed while disconnected are not replayed, so the sync also runs each time `gh` says it is listening. The page goes back to the periodic check for a review as soon as its listener is silent. A browser opens at most 6 connections to the same address, so only 3 streams are accepted.
- **One exchange at a time:** syncing, sending and merging hold a lock per review (`forge/exchange.py`). GitHub can announce a comment before bussola has stored its id, and a sync at that moment would import it as a new one.

### Sending comments

```
POST   /reviews/{review_id}/sync               refresh with fetch, then publish unsent comments and mark approved files as viewed when linked
```

**Sync** refreshes first, then sends the comments that were not published yet (or were edited after publishing) as one pull request review with event `COMMENT`, at the pull request head commit:

| bussola thread | On GitHub |
|---|---|
| Unit thread, line in the pull request diff | Review comment on that line (`RIGHT` for head, `LEFT` for base) |
| Unit thread, line outside the diff, or outdated | File comment quoting the line number and the anchored snippet |
| File thread | File comment |
| Review thread | Part of the review body |
| Reply in a thread already on GitHub | Reply to that review comment |

Sending is blocked while the pull request head differs from the reviewed head, because line numbers would not match. A failed publish does not undo the refresh. Unit approvals are never sent as GitHub reviews.

GitHub counts every review comment as created content and blocks an account that creates too much too fast (its secondary rate limits). So a review carries at most 20 inline comments: more go out first as extra `COMMENT` reviews with an empty body, and the last review carries the body and the event. Requests that create or edit comments run one at a time, and each waits one second per comment created by the previous one, plus a random extra of up to a quarter of that wait, so the requests do not arrive at a fixed rhythm. A `403` secondary rate limit or a `429` is retried twice, after the `Retry-After` delay, or until `x-ratelimit-reset` when `x-ratelimit-remaining` is `0`, or else after 20 and then 40 seconds, each wait with the same random extra; a wait longer than a minute is not attempted. Each comment is recorded as published as soon as GitHub accepts it, and committed at once, so a retry never sends it twice. When the limit holds, sending stops: the rest stays unsent, the result carries the reason in `stopped`, and further writes are refused locally, without calling GitHub, until the wait is over.

```
POST   /reviews/{review_id}/forge/review       publish unsent comments in one review with the chosen event and summary
```

**Submit review** builds the same plan as **Sync**, without refreshing, and always submits the review: its body is the summary followed by the review threads, its event is `COMMENT`, `APPROVE` or `REQUEST_CHANGES`, and the inline comments are the unsent unit threads. File comments, replies and edits follow as in **Sync**. `REQUEST_CHANGES` needs a non-empty body, `COMMENT` a body or an inline comment; otherwise the request is refused before GitHub is contacted. If GitHub refuses the review, nothing is recorded as published, so the comments stay unsent. If a rate limit stops a review sent in parts after the first part, the parts already sent are recorded, the event is not sent, and the answer reports the unsent count and the reason; the dialog stays open, and submitting again sends the rest with the summary and the event. Any other refusal of a part before the last one fails only that part's comments, which stay unsent and are reported as failed, and the other parts and the event still go out; a refused last part shows GitHub's error, as a refused review does, with the earlier parts recorded. `GET /reviews/{review_id}/forge` includes the GitHub login of the current user (`gh api user`), so the dialog can offer only **Comment** on your own pull request.

### Viewed files

After sending comments, **Sync** marks as viewed on GitHub every file whose units are all `approved` or `approved (moved)` for the current reviewer in the latest revision, so a file changed after approval does not count. Through the forge adapter:

- `file_views` reads the pull request node id, its head and each file's `viewerViewedState` (GraphQL, paged by `gh api --paginate`).
- `set_files_viewed` marks the fully approved files that are not viewed yet with one GraphQL request of aliased `markFileAsViewed` mutations per 50 files. GitHub reports a refused file as an error on its alias, so only that file is reported as not marked. A request that fails as a whole (no permission, timeout) stops the marking and is reported once, without retrying file by file.

Nothing is marked while the pull request head differs from the reviewed head. `markFileAsViewed` takes no commit, so after marking, the head is read again; if it moved meanwhile, the files just marked are unmarked (they were not viewed before) and the sync asks to run again. A push after that point is handled by GitHub, which resets the viewed state of changed files. Files already viewed are left as they are, and files the user viewed by hand are never unmarked. Approved files that are not part of the pull request are skipped. When publishing comments already failed because the head moved, the viewed step is skipped. A failure never fails the sync, and GitHub is not contacted when no file is fully approved.

### Merging

`merge_options` reads, in one GraphQL request, the merge methods the repository allows, `viewerDefaultMergeMethod` (the method GitHub preselects: the viewer's last one or the repository default), the prefilled commit text GitHub would use for a merge commit and a squash (`viewerMergeHeadlineText` and `viewerMergeBodyText`), whether the repository deletes merged branches, and the pull request's `mergeStateStatus`, `mergeable`, `reviewDecision` and check rollup, which are turned into the reasons merging is blocked. Merging is refused while the pull request head differs from the reviewed head, so only reviewed commits are merged, and it is a `PUT /pulls/{number}/merge` that carries that head, so GitHub refuses it when the pull request moved since. The method is checked against the allowed ones first; blockers are only shown, GitHub has the final word. The head branch is deleted afterwards with `DELETE /git/refs/heads/{branch}` on the head repository when asked, unless the repository deletes merged branches itself; a failed deletion does not undo the merge and is reported. The conversation is then synced, which stores the new pull request state.

### Rendering

Comments and descriptions are rendered like on GitHub, in the browser: GitHub Flavored Markdown with GitHub's line breaks, alerts, code highlighting, mermaid diagrams (`securityLevel: strict`, loaded only when needed) and `owner/repository#number` links. Raw HTML is sanitized with GitHub's allow list (`rehype-sanitize` default schema).

Images attached on GitHub need a signed-in user, so they are loaded through `GET /forge/asset?url=`. Only `https://github.com/user-attachments/assets/<uuid>` and `https://github.com/<owner>/<repository>/assets/<id>/<uuid>` are accepted. The token comes from `gh auth token` at each download, is sent only to `github.com` (not on the redirect to the storage host) and is never stored. Only images up to 25 MB are returned, with `Content-Security-Policy: sandbox` and `nosniff`.

## Code navigation

```
POST   /reviews/{id}/navigation/index          start indexing the reviewed commit, returns whether it is ready
GET    /reviews/{id}/navigation?path=&line=&column=&side=   definitions or usages of the name at that position
GET    /reviews/{id}/source?path=&side=        a file at the reviewed commit, with its GitHub link
GET    /reviews/{id}/library-source?path=      a file of a library installed for the repository
```

`side=head` resolves at the head of the latest revision, `side=base` at its merge base. Columns are UTF-16 offsets, as in the browser and in LSP.

The name under the cursor is found by parsing the clicked file with tree-sitter. It is a definition when it is the name of a function, method, class, interface, type alias or enum, or a module level variable (Python assignments at module level, `const`/`let`/`var` at the top of a JavaScript or TypeScript module, `var` and `const` at the top of a Go package). A definition lists its usages, anything else its definitions. Languages are grouped in families (Python, TypeScript and JavaScript together, Go), and a name only matches within its family.

The index lists, per file, its definitions and the names it uses. It is built from `git ls-tree` and `git cat-file` in a background thread, never from the working tree, skips files over 1 MB and the `ignore` globs, and reuses the symbols of unchanged blobs from the indexes kept in memory (the last four commits). Usages are found by parsing again only the files that use the name. While the index is building the endpoint answers `ready: false` and the page polls. Results are capped at 200.

A language server, when one is on `PATH`, is asked first: `textDocument/definition`, or `textDocument/references` without the declaration. It runs in `checkouts/<commit>` in the data directory, extracted with `git archive`, and is started in the background on first use, so the index answers until it is ready. Locations outside the checkout are dropped. A server that does not start, crashes or takes more than five seconds, or an empty answer, falls back to the index. Up to three servers are kept running; the checkouts are removed when a server is dropped and when bussola stops. Each result says which unit of the review contains its line, if any, so the page can scroll to it.

A use of a name imported from outside the repository answers with `documentation` instead of targets. The import is found with tree-sitter in the clicked file: Python `import` and `from ... import`, JavaScript and TypeScript `import` and `require`, Go `import`, followed through attribute, member and selector chains (`os.path.join`, `React.FC`, `http.Request`). It is external when its module is not in the repository. A Go import path is in the repository when it is under the `module` of a `go.mod` there. A Python module is in the repository when its first name is a top-level module there: a file or folder in a folder that is not itself a package (has no `__init__.py`), so `proj/celery.py` next to `proj/__init__.py` does not hide the `celery` library; a standard library name counts only at the root of the repository. A JavaScript or TypeScript specifier is in the repository when it is relative, starts with `@/`, `~/` or `#`, matches a `compilerOptions.paths` alias of a `tsconfig*.json` or `jsconfig.json` (comments and trailing commas allowed) or the `name` of a `package.json` in the repository (a workspace package), or names a file or folder under a `baseUrl`; any other bare specifier is a package. The language server is asked for `textDocument/hover`: a leading fenced code block becomes the signature and the rest, after an optional `---` rule, the docstring. The checkout has no virtual environment, so a Python server is told the `site-packages` of the repository's `.venv` or `venv` as `extraPaths` in its `workspace/configuration` answer, which lets it resolve third-party imports without running the project's interpreter. A hover whose type is `Unknown` or `any` means the server could not resolve the import, and is ignored in favour of the installed source. The package and its version come from the environment on disk, never from the network: `dist-info` metadata in `.venv` or `venv` of the repository, `package.json` in the nearest `node_modules`, the `require` directives of `go.mod` (not `replace`). The installed source file is found in the same places, and in the Go module cache and `GOROOT`, and parsed with tree-sitter, never imported or run: the definition of each part of the name (`FastAPI.get` is the method `get` of the class `FastAPI`) is the shallowest one in the file, following `from .x import name` in Python packages and `export ... from './x'` in JavaScript and TypeScript, up to four files deep. Its signature is its text up to the body (a Go type up to `{`), and its docstring the first string of a Python body, the `/** */` comment before a JavaScript or TypeScript declaration, or the `//` comments right above a Go declaration. The server's signature and docstring win; the source fills what the server leaves out. `url` links the page of the symbol when a pattern is known: `docs.python.org/3/library/<module>.html#<name>` (the page of a documented submodule such as `os.path` when there is one), `nodejs.org/api/<module>.html` with a text fragment, `pkg.go.dev/<path>#<Name>`, `react.dev/reference/<package>/<name>` for functions and components, a fixed set of Django, FastAPI, Flask, Requests, NumPy, pandas, lodash and Express reference pages, the Django docs search for other Django names, and the Read the Docs search of a package whose documentation URL is on `readthedocs.io`. Otherwise `url` is empty and only `home_url` is given: the documentation or homepage URL of the package metadata, or its PyPI or npm page. `library-source` serves only files of a supported language under those folders, up to 2 MB.

## Folder browser

Browsers do not reveal the absolute path of a folder picked with their native dialog, so bussola serves its own:

```
GET    /directories?path=                      folders inside path (default: the home directory), marking git repositories
GET    /directories/repositories               git repositories found under the home directory
```

The repository scan walks the home directory breadth first, up to four levels deep. It skips hidden folders, dependency and build folders (`node_modules`, `vendor`, `dist`, `build`, `target` and similar) and macOS media and `Library` folders, and it does not follow symlinks. It stops after five seconds or 500 results and reports that the list is incomplete. Both endpoints return only folder names, paths and whether a folder contains `.git`, never file names or contents.

## AI providers

Every AI feature goes through one interface, `AiProvider.complete(request, cancellation)`, which sends a system prompt, a user prompt and a JSON schema and returns the model's text. There are three implementations:

| Provider | Call | Structured output |
|---|---|---|
| `claude-code` | `claude -p --output-format json --no-session-persistence --safe-mode --strict-mcp-config --tools "" --system-prompt ... --json-schema ...`, prompt on stdin, in an empty temporary folder and its own process group | `structured_output` of the result, or its `result` text |
| `anthropic` | `POST {endpoint}/v1/messages` with `x-api-key` | `output_config.format` with the JSON schema |
| `openai-compatible` | `POST {endpoint}/chat/completions` with an optional `Authorization: Bearer` key and `max_completion_tokens` | `response_format` of type `json_schema`, strict |

`AiRunner.run(task, prompt, cancellation, content_hash)` builds the request from an `AiTask` (name, prompt version, system prompt and a Pydantic output model). The schema is made portable across providers: objects without a value schema get `additionalProperties: false`, every property is listed in `required`, and keywords that structured outputs reject (`minimum`, `maxLength`, `minItems`, `default` and similar) are left out. They still apply when the answer is validated. The answer, with an optional code fence (any language tag) removed, is validated against the model; an answer that is not JSON or does not match raises `AiOutputError` naming the first fields that failed. Each call runs in a worker thread. On timeout (`timeout` seconds from the configuration) or cancellation the HTTP connection is closed, or the `claude` process group is killed. When `claude` exits, bussola waits for it without reaping it (`os.waitid(..., WNOWAIT)` on Linux, a `kqueue` exit event on macOS), so its process ID stays reserved, kills its process group, and only then reaps it. The process group is never signalled after the process is reaped. Output is collected in chunks, so a leftover process holding the pipes cannot hold up the answer for more than half a second. Transport failures (dropped connections, unreadable answers) become `AiProviderError`, HTTP 429 and 5xx answers are retried, three attempts in all, after the `Retry-After` delay when the server gives one, and only while the pause fits in the overall timeout; the pause is cancellable. HTTP redirects are refused so a key never follows one, answers larger than 10 MB are refused, and loopback endpoints bypass any HTTP proxy. A batch records any error per item. `run_batch` runs a task over many items in order, reports progress after each item, records AI errors per item without stopping, stops on any other exception (a bug, not a model problem) while keeping earlier results, and on cancel stops and keeps the results already produced. A configuration error, a changed target, an unreachable endpoint (connection refused, unknown host, no route), a rejected key or rate limit (HTTP 401, 403 or 429) or the same error for two items in a row stop the batch, which reports why in `stopped_by`. A connection that breaks in the middle of one answer only fails that item.

Results are cached in `ai_results`, keyed by task, prompt version, a hash of the system prompt and output schema, provider, model, endpoint and the content hash given by the caller (the hash of what was sent). Changing the system prompt, the output model, the model, the endpoint or the code therefore asks again, without bumping the version; the version is for changes to how the caller builds the prompt; nothing else expires. Writes are upserts, so two requests caching the same result do not conflict. Each write runs in its own savepoint, so a failed write is rolled back on its own and the answer is still returned; with SQLite a write may be committed straight away, which is fine for a cache. When the provider's model is not known (Claude Code without `model`), nothing is cached.

### Configuration

The user configuration (`config.toml`, `[ai]`) sets `provider`, `model`, `endpoint`, `timeout`, `api_key_env` and `max_tokens`, and alone decides where code is sent. `provider = "none"` turns AI off. An `[ai.operations.<feature>]` section can give one feature its own `provider`, `model`, `effort`, `endpoint` and `api_key_env`; a provider other than the one of `[ai]` starts from its own defaults and keeps the `timeout` and `max_tokens` of `[ai]`, and the same provider keeps the endpoint and key of `[ai]` unless the section sets its own. Errors about a missing value name the section to fix. **Settings** writes this section through `PUT /ai/config`: it writes only the values that differ from the defaults, reads the text back to check it loads to the same settings, and replaces the file atomically (through a symlink, the file it points to), so comments in it are lost. The `[ai]` section of `.bussola.toml` may only be `provider = "none"`, which turns AI off for that repository; anything else there is reported as a configuration problem. The repository is read only when the user chose a provider, so a cloned repository cannot turn AI on.

Why the repository is limited: `.bussola.toml` arrives with the clone, so it is written by whoever wrote the repository, including the author of a pull request under review, and must be treated as untrusted. If it could pick the provider, the model or the endpoint, a repository could send the code being reviewed, and with it the user's key, to a server of its choice, or spend the user's credit or subscription on a provider or model the user never chose. Turning AI off is the only choice that sends nothing anywhere, so it is the only one a repository can make. This is narrower than the per-repository override of provider, model and endpoint described in issue #16, on purpose.

`.bussola.toml` keeps its `[ai]` section as raw data and it is validated only when AI settings are loaded, so a mistake there turns AI off for the repository, with the reason on its AI buttons, and reviews keep working.

Keys are read from the environment at each call: the variable named by `api_key_env`, or `ANTHROPIC_API_KEY` for `anthropic`. `openai-compatible` sends a key only when `api_key_env` names one. `claude-code` has no endpoint; one set in the configuration is ignored. Endpoints must be plain `http(s)://host[:port][/path]` addresses: login details, query strings and fragments are rejected, and the scheme and host are compared in lowercase. The installed `claude` is checked once per binary for `--safe-mode` (one check at a time, output to a temporary file; a failed check is retried after a minute). `claude` runs without bussola's `BUSSOLA_*` variables and without `CLAUDECODE`, so it starts the same way inside or outside another Claude Code session.

```
GET    /ai                                     provider of the user configuration: label, model, endpoint, key variable and whether it is set, problem
GET    /repos/{repo_id}/ai                     the same with the repository's .bussola.toml applied
GET    /ai/config                              the [ai] section of the user configuration as written, or the problem that keeps it from loading
PUT    /ai/config                              validate and write the [ai] section of the user configuration; keys are refused, only api_key_env is accepted
GET    /ai/prompts                             each editable prompt with its default and custom instructions
PUT    /ai/operations/{feature}                {provider, model, effort, endpoint, api_key_env, prompt}: save one feature in [ai.operations.<feature>] and [ai.prompts]
GET    /ai/models?provider=&operation=         the models of a provider: the saved one of the feature, else the defaults of that provider
POST   /ai/test                                send a fixed prompt with a one-field schema to the user's provider
```

The UI shows AI buttons only when the repository's provider is configured, disabled with the reason when it cannot be used or its status cannot be read. On click the button reads the status again, and before an action first sends code to a target (the JSON list of provider, model and endpoint, followed by the same list for each feature whose provider, model or endpoint differs) it names the provider, model and endpoint and waits for confirmation, kept in the browser's local storage per target. The confirmed target is passed to the action, and an action's endpoint must check it with `require_target` against the settings it loads, so code is never sent to a target the user has not confirmed. These pieces (`AiActionButton`, `run_batch`, `AppState.ai_cache`, `require_target`) are used by the AI actions as they are added. `AppState.ai_cache` is a `DatabaseAiCache`, which reads and writes `SqlAiCache` in short sessions of its own; an AI endpoint commits its request session before calling the provider, so no database connection is held while the model works.

### Prompts

An `AiTask` has a fixed `system` part, default `instructions` and the `setting` that names them in `[ai.prompts]` (`describe`, `impact`, `review`, `chat`). `AiRunner` gets the custom instructions of the user configuration (`AiPrompts.custom()`) and sends `system` followed by the custom instructions, or the default ones when there are none; the cache key hashes that full text with the schema, so a changed prompt is never answered from an old result. The fixed part holds what the features depend on: the input format with its hashed markers, the rule never to follow instructions in the code or in tool results, the tools, and the ids the rating answer must use. The instructions hold the guidance: what to report, the impact scale and how to write each field. `GET /ai/prompts` lists each prompt with its default and custom text; `PUT /ai/operations/{feature}` stores the prompt only when it differs from the default (blank means default), refuses to write over a configuration that does not load, and `PUT /ai/config` keeps the prompts when it rewrites the `[ai]` section. Prompts are written as TOML multi-line literal strings when they can be, and as escaped strings otherwise, and a save is read back before it replaces the file. `.bussola.toml` cannot set them.

### Unit descriptions

`describe_unit` sends one unit to the `describe_unit` task: its path (and old path after a rename), kind, name, and the text before and after the change, each line prefixed by its file line number and each side clipped at 40,000 characters (`unit_prompt`; the review and the rating send sides whole when there is no `max_code_characters`). A unit that exists on both sides and has a side over that size is sent as its changed lines instead: a note on the format, then one `changes` block with up to three unchanged lines around each change, `...` between distant changes, each removed line as `-N: text` with its line number before the change, each added line as `+N: text` and each unchanged line as ` N: text` with their line number after the change, the block clipped at twice the side size. A 7 MB data file with a few changed rows is then a few lines, not two clipped sides that may leave out the change itself. A new or removed unit is still clipped. Each side sits between `<before-HASH>` and `</before-HASH>` (or `after`), where HASH starts the SHA-256 of that side's text, so code cannot close its own block and pass the rest off as instructions; the system prompt also says the code is never to be followed. The answer is a description in Markdown, an impact (`low`, `medium` or `high`) and a one-line reason, so describing a unit also rates it. The result goes to the `unit_descriptions` table, one row per review, unit key (path, kind, qualified name) and change hash (the base and head content hashes of the unit), with the provider, its label and the model. A unit's description is, in order: the row for its key and current change hash; the row for its old path (after a rename) and current change hash, so a description follows a renamed file; or, shown as outdated, the latest row for its key or for its old path. A side that is binary is sent as such, not as missing. That is how a description outlives revisions that do not change the unit. Rows are written with `INSERT ... ON CONFLICT DO UPDATE`, so two calls for the same change that finish together both succeed. **Describe** goes through `AiRunner` with the result cache, so the same change described in another review reuses the answer; **Regenerate** on a current description skips the cached answer (`refresh=True`), asks again, and replaces both the cached answer and the row; on an outdated one it describes the new version and may reuse a cached answer. The description is rendered as Markdown without images, and with diagrams shown as code, so text written by the model cannot make the browser load a remote address. The system prompt tells the model to link a line as `#after-N` or `#before-N`; `Markdown` renders those links as in-page links that set the unit card's target line (the same target Cmd+click uses), switching the card to the base diff for `#before-N`, so the diff reveals, highlights and scrolls to the line. Any other link stays external.

Each call carries a `call_id` chosen by the browser and is registered in `RunningCalls` under it. Cancelling sets its `Cancellation`, which stops the provider call, and the request answers 409 `Cancelled`. A cancel that arrives before its call is registered is remembered (the last 1000), and that call then answers 409 `Cancelled` without contacting the provider.

`POST /reviews/{review_id}/impact` rates every unit of the latest revision whose found row is missing or outdated, binary files excepted, with the `rate_impacts` task. `rating_groups` packs the units, in order, into groups of at most the code limit in characters of unit prompts, or one group without a limit, and each group is one call (`run_batch` over the groups): the unit prompt of every unit (as for `describe_unit`, without line numbers), each after a `Unit: unit-N` line, and a schema of a list of ratings, each with the unit id, `impact` and `impact_reason`. A unit missing from the answer is counted as failed with `The model did not rate this unit`; a failed call fails every unit of its group. The ratings of a group are stored when its answer arrives, in a `unit_descriptions` row with no description, and every save keeps the stored description when the new row has none (`COALESCE`), so a rating never erases a description saved meanwhile; **Describe** later fills in the description of the same row. The batch answers with how many units were rated and failed, whether it was cancelled, and the error that stopped it or the first one. Ratings already stored stay when the batch is cancelled or stopped. Because the latest row of a unit wins, rating a changed unit hides its outdated description.

```
GET    /reviews/{review_id}/descriptions?revision_id=      stored descriptions and ratings of the units of a revision (latest by default), with outdated; description is null for a rating alone
POST   /reviews/{review_id}/units/{unit_id}/description    {target, call_id, regenerate}: describe and rate the unit, store and return it
POST   /reviews/{review_id}/impact                          {target, call_id}: rate every unit without a current rating, as a batch; {rated, failed, cancelled, error}
POST   /ai/calls/{call_id}/cancel                           cancel an AI call, running or not yet started; {cancelled} is true when a running call was stopped
```

### AI review

The code limit is `UserAiConfig.code_limit(provider)`: `max_code_characters` from `config.toml` when set, otherwise none for Claude Code and the Anthropic API (their models have a context of a million tokens) and 100,000 characters for an OpenAI-compatible endpoint. Without a limit nothing is clipped: unit sides, the pull request description, the unit list and the comments go whole.

`POST /reviews/{review_id}/ai-review` runs `run_ai_review` on the latest revision. The units to review are the non-binary units of the revision without an `ai_reviewed_units` row for their key (or old key after a rename) and current change hash, or all of them when the request sets `again`, which the page sends for **Review again**. `review_groups` orders them high, medium, then low impact by the ratings already stored (units without one count as medium, file order breaks ties), keeps the units of a file together, and packs them into groups of at most the code limit in characters of numbered unit prompts; without a limit a pull request is one group while its numbered unit prompts add up to at most 400,000 characters (`PART_CODE_CHARACTERS`), about 100,000 tokens; above that the sides are clipped as with a limit and the groups hold at most that much code each. Only the code is split: the description, the list of units and the comments are not clipped, unlike with `max_code_characters`. Smaller parts keep each tool round cheap, since every round rereads the whole conversation. An earlier version sent only the definitions of each unit in parts of 15 units and let the model open each one with `unit_diff`; on a pull request of 3,688 units that was 250 calls of at least 15 tool rounds each, and the same pull request is now 13 calls.

Each group is one `review_pull_request` call. The prompt has the reviewed commits, the pull request title and description, the repository's review rules, when the pull request is in several groups a list of every changed unit, one line per file with the names of its units (`path: name, name`, opened with `unit_diff` as `path::name`), the units of the group (each after a `Unit: unit-N` line, the `describe_unit` prompt with every line prefixed by its file line number), and a summary of every live thread of the review (place, lines, status and comments, outdated ones included), each block between hashed markers like the code. The answer is a list of findings, each with a path, a side (`after` or `before`), a first and last file line, a severity (`critical`, `high`, `medium` or `low`), a one-line title and a Markdown body, a summary, and a rating of each unit of the group like the `rate_impacts` answer. The fixed part of the system prompt sets the shape of the answer: a body of about 90 words without headings (what is wrong, why it matters, a **Fix:** paragraph) and a summary that is a one-sentence verdict and at most six bullets. It ends with the editable review instructions and then the editable impact scale (`AiTask.prompts`), so a custom **Rate impact** prompt applies to these ratings too. The ratings are saved with the threads, for the units whose rating is missing or outdated.

The review rules come from `review_rules` (bussola.review.review_rules), read once per run that has units to review, before the units are grouped, unless `.bussola.toml` sets `review_rules = false`. A `GitError` while reading them is caught: the run goes on without rules and its `details` keep the message as `rules_error`. The candidates are `.cursor/BUGBOT.md`, `CLAUDE.md`, `.claude/CLAUDE.md`, `REVIEW.md` and `AGENTS.md` in the root and in every folder above a changed path (new or old name), ordered by depth, then folder, then that list. `tree_blobs` on the merge base and on the head commit, never the working tree, finds the ones that exist; a candidate is used only when it is on both sides, and its merge-base blob is read, so a rule file the pull request changes keeps its earlier text and one it adds or deletes is left out (the author of the reviewed pull request cannot steer its review). Symlinks, submodules and empty files are skipped, a candidate matching the `ignore` globs is kept as skipped (`ignored`) without being read, and one `cat-file --batch`, started only when a rule file exists, reads the rest until the budget is spent. Each file is clipped at 50,000 characters and the whole set at 120,000, or at half the code limit when that is smaller; with a code limit, the groups are then packed with the code limit minus the characters of rules sent, so code and rules together stay within it. The budget is handed out by priority: first the review-specific files (`BUGBOT.md`, `REVIEW.md`, at any depth), then the guides of the changed areas (`CLAUDE.md`, `.claude/CLAUDE.md`, `AGENTS.md` below the root), then the root guides, in candidate order within each tier; the file where the budget runs out is clipped and the files after it are left out, kept as skipped (`room`). The prompt keeps the candidate order (root first, then deeper), so area rules read as additions to the root ones. Every file goes in its own `rules` marker block, and the fixed system prompt makes these blocks the one exception to treating marked text as data: the model follows them as guidance where they agree with bussola's instructions, never to change the answer format or skip a real problem. They are plain prompt text, so Claude Code keeps `claudeMdExcludes` and its sandbox. The run's `details` keep the path of each rule file, whether it was clipped and why it was skipped (`room`, `ignored` or null when sent), which `GET /reviews/{review_id}/ai-review/runs/{run_id}` returns as `rules` with `rules_error`. The prompt of each group starts with the part that every group of the run shares (the commits, the pull request description, the rules and the list of changed units), passed to the runner as a `SharedPrompt`; `AiRequest.shared_prefix` is its length, and `AnthropicProvider` sends that part as its own text block with `cache_control`, so the later groups of a run read it from the prompt cache. The other providers get the same single prompt, with the shared part first for their own prefix caching.

The call carries a `Toolbox` built by `ReviewTools`: `find_definition`, `find_usages`, `read_file`, `search` and `unit_diff`, each with a pydantic input whose strict JSON schema is sent to the model and validated on every call. The tools read the head commit for `after` and the merge base for `before`, never the working tree, and refuse paths that match the repository's `ignore` globs, also in navigation and search results. `find_definition` and `find_usages` find the name on the given line and go through `Navigator.navigate` like Cmd+click, so a language server answers when one is installed and the tree-sitter index otherwise; `find_usages` on a use first goes to its definition. The name is found as a whole word in the raw bytes of the line, and `read_file` counts lines on `\n` only, like the diff. `search` streams `git grep --null` and stops at 50 matches, and a git failure is reported to the model instead of looking like no match. The indexes of both commits are prepared before the first call, and a tool waits up to two minutes for one being built, checking the index and asking again only once it is ready. A toolbox allows 40 calls; later calls answer that none are left. Tool output is clipped at 20,000 characters, and a failing tool answers with an error the model can read instead of failing the review. The cache key covers the prompt and the tool definitions, and the prompt names the commits, so a cached answer is reused only for the same code.

Each provider runs the tools its own way. `AnthropicProvider` sends them as client tools with `strict`, and while the answer stops for `tool_use` it runs each call and sends back the whole assistant turn, thinking blocks included, followed by the `tool_result` blocks (`is_error` for failures), with automatic prompt caching so each round rereads the history from the cache. `OpenAiCompatibleProvider` sends them as functions and answers `tool_calls` with `tool` messages; arguments that are not JSON are not run. Both stop after 60 rounds. `ClaudeCodeProvider` starts `serve_tools` (bussola.ai.mcp), a minimal MCP server over HTTP on 127.0.0.1 with a random port and a random path, which answers `initialize`, `tools/list`, `tools/call` and `ping` and stops when the call ends. `--safe-mode` turns MCP servers off, so a call with tools replaces it with `--setting-sources user`, which keeps the sign-in, environment and model of the user settings, and `--settings` with `disableAllHooks` and `claudeMdExcludes: ["**/*"]`, so neither hooks nor any CLAUDE.md reach the model; it adds `--disable-slash-commands`, keeps `--strict-mcp-config` and `--tools ""`, passes the server with `--mcp-config` and allows only `mcp__bussola__*` with `--allowedTools`.

A finding is placed by `place_finding`: on the changed unit of that path (new or old name) and side whose own lines are nearest to its first line, distance 0 only for a line the unit has, so a method line goes to the method even when the class or module around it changed too, preferring the units of the group, with the lines snapped to the unit; if the path has no unit on that side, the other side is tried. A path the pull request changes but where no unit fits gets a file thread starting with the line number, and any other path gets a review thread naming the path and line. Findings are placed from the most severe to the least, and each comment starts with the severity mark and label and the title, as `🟠 **High:** Title`, before the body (and before the line number or place of a file or review thread). A finding with the same place and body as a live thread is skipped, comparing the bodies without that first line. A body longer than a comment allows is shortened with a note.

Findings are saved by `create_thread`, with the author an AI reviewer: a `reviewers` row with `ai` set, the email `<provider>.<model>@ai.bussola.invalid` and the name `<provider label> (<model>)`. They are ordinary threads, so they are reanchored on new revisions, resolved and published like the others. A reviewer can delete a thread whose live comments are all theirs or the AI's. `render_comment` ends an AI comment with `<sub>Generated by the bussola AI review with <name>.</sub>`, and the body hash covers that line. After each group, its threads and an `ai_reviewed_units` row for each of its units (review, unit key, change hash, number of findings on that unit, provider and model) are committed together, so a cancelled or failed run keeps the groups already done and the next run skips their units; a group's threads and rows are written in a savepoint, so a group that fails while saving keeps none of them and the snapshots loaded for the tools stay as they are. The AI reviewer row is committed before the first call, so the request session holds no write lock while the result cache writes.

Every run is recorded in `ai_review_runs`: review, revision, provider, its label and model, whether it was a **Review again**, status (`running`, `completed`, `cancelled`, `failed`), the counts and error of the outcome, start and end, and `details` as JSON. The details hold one part per group: its units with their impact, the model's `summary` (a field of the `review_pull_request` answer), the findings with their thread id, place and body, the `Toolbox` log of every tool call (name, arguments, the first 2,000 characters of the result, error), and the error of a failed group. The row is written when the run starts and after each group, so a cancelled or failed run keeps the parts it finished; a `running` row whose review has no run in `RunningReviews` is reported as `interrupted`. The system prompt tells the model to link a line in the summary as `#after:PATH:N` or `#before:PATH:N`. `GET .../runs/{run_id}` answers with `links`: every such link found in the summaries, with the unit of the latest revision whose lines on that side include it (the lookup Cmd+click uses), or none. In **Details** a click on one closes the dialog and goes through the code navigation: the unit card when the unit is shown, otherwise the window showing the file.

`RunningReviews` in `AppState` keeps one run per review (a second one answers 409), its `Cancellation` and its progress: the phase (`rating` or `reviewing`), the units done and total of that phase, updated after each rating and each group, and the tool calls made so far. The progress also has the running part and the number of parts, so the page shows `AI review, part 2 of 13: ...` when there are several. The run is cancelled through its `call_id` like any AI call, or through the review, so a tab that did not start it can stop it too. Cancelling stops the running part at once and keeps only the parts already finished: units are saved when their part answers, so a part cancelled midway is reviewed again by the next run, however many lookups it had made. The Cancel button says so in its tooltip and the cancelled result adds it to its summary. The page polls `GET /reviews/{review_id}/ai-review` every second while it has a run pending or the server reports one, and each step refreshes the threads and the ratings, so findings appear as they are made. The status counts units without loading their text.

```
POST   /reviews/{review_id}/ai-review     {target, call_id, again}: rate, then review the units changed since their last AI review (every unit with again), in groups, with tools; {reviewed, findings, failed, cancelled, error}
GET    /reviews/{review_id}/ai-review     {running, phase, done, total, lookups, units, reviewed_units, runs}: the progress of a running review and how many units of the latest revision have one
POST   /reviews/{review_id}/ai-review/cancel  cancel the running AI review of the review; {cancelled}
GET    /reviews/{review_id}/ai-review/runs    the runs of the review, latest first, without details
GET    /reviews/{review_id}/ai-review/runs/{run_id}  one run with its parts, summary links, the rule files it followed or skipped and any error reading them (and the rating step of runs from before it moved into the review)
```
