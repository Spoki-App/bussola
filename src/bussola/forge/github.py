import json
import os
import re
import shutil
import subprocess
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any, cast

from bussola.errors import InvalidRequestError
from bussola.forge.base import (
    Asset,
    BranchDeletion,
    CommitText,
    Conversation,
    FileViews,
    ForgeError,
    ForgeStatus,
    HeadBranch,
    InlineComment,
    LineRanges,
    MergeMethod,
    MergeOptions,
    MergeRequest,
    MergeStatus,
    NoteSource,
    PullApproval,
    PullRequest,
    PullRequestReview,
    PullRequestStack,
    PullSignal,
    RateLimitError,
    RemoteComment,
    ReviewEvent,
    ReviewSubmission,
    StackedPullRequest,
    SubmittedReview,
    UnknownOutcomeError,
)
from bussola.forge.event_listener import EventListener
from bussola.forge.github_conversation import (
    ISSUE_COMMENT_PREFIX,
    REVIEW_PREFIX,
    ConversationReader,
    PullAddress,
)
from bussola.forge.rate_limits import (
    FORBIDDEN,
    MAX_RATE_LIMIT_WAIT_SECONDS,
    RATE_LIMIT_RETRIES,
    SECONDS_PER_CREATED_ITEM,
    Clock,
    SystemClock,
    is_rate_limited,
    parse_response,
    rate_limit_message,
    retry_delay,
    with_jitter,
)

GH = "gh"
PROVIDER = "github"
GH_TIMEOUT_SECONDS = 60
UNREADABLE_REPLY = re.compile(r"unexpected end of JSON input|invalid character .+ (?:looking for|after|in) ")
BAD_REQUEST = 400
SERVER_ERROR = 500
REVIEW_STATES = {ReviewEvent.COMMENT: "COMMENTED", ReviewEvent.APPROVE: "APPROVED", ReviewEvent.REQUEST_CHANGES: "CHANGES_REQUESTED"}
GH_ENV = {"GH_PROMPT_DISABLED": "1", "NO_COLOR": "1", "GH_NO_UPDATE_NOTIFIER": "1"}
PR_FIELDS = "number,title,url,headRefOid,headRefName,baseRefName,author,state,isDraft,body"
PR_LIST_LIMIT = 100
OPEN_PULLS_QUERY = """
query($owner: String!, $name: String!, $limit: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: $limit, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes {
        number title url headRefOid headRefName baseRefName state isDraft
        author { login }
        comments { totalCount }
        reviewThreads(first: 100) { pageInfo { hasNextPage endCursor } nodes { isResolved comments { totalCount } } }
      }
    }
  }
}
"""
OPEN_PULL_THREADS_QUERY = """
query OpenPullThreads($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } nodes { isResolved comments { totalCount } } }
    }
  }
}
"""
PULL_STACK_QUERY = """
query PullStack($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      stack {
        number
        entries(first: 100) { nodes { position pullRequest { number title url state } } }
      }
    }
  }
}
"""
STACKS_UNSUPPORTED = re.compile(r"Field 'stack(Entry)?' doesn't exist on type 'PullRequest'")
REPOSITORY_NAME = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
REMOTE_PATTERNS = (
    re.compile(r"^git@github\.com:(?P<repo>[^/]+/[^/]+?)(?:\.git)?/?$"),
    re.compile(r"^(?:https?|ssh|git)://(?:[^@/]+@)?github\.com(?::\d+)?/(?P<repo>[^/]+/[^/]+?)(?:\.git)?/?$"),
)
HUNK_HEADER = re.compile(r"^@@ -(?P<old>\d+)(?:,(?P<old_count>\d+))? \+(?P<new>\d+)(?:,(?P<new_count>\d+))? @@", re.MULTILINE)

COLLABORATORS_QUERY = """
query Collaborators($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { assignableUsers(first: 100) { nodes { login } } }
}
"""
PARTICIPANTS_QUERY = """
query Participants($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    assignableUsers(first: 100) { nodes { login } }
    pullRequest(number: $number) {
      author { login }
      reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { login } } } }
      participants(first: 100) { nodes { login } }
    }
  }
}
"""
RESOLVE_THREAD_MUTATION = """
mutation($threadId: ID!) {
  resolveReviewThread(input: {threadId: $threadId}) { thread { isResolved } }
}
"""
UNRESOLVE_THREAD_MUTATION = """
mutation($threadId: ID!) {
  unresolveReviewThread(input: {threadId: $threadId}) { thread { isResolved } }
}
"""
FILE_VIEWS_QUERY = """
query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id headRefOid
      files(first: 100, after: $endCursor) {
        nodes { path viewerViewedState }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}
"""
FILE_VIEWED_FIELD = "f{index}: {mutation}(input: {{pullRequestId: $pullRequestId, path: $p{index}}}) {{ clientMutationId }}"
VIEWED_STATE = "VIEWED"
ASSET_URL = re.compile(r"https://github\.com/(?:user-attachments/assets/[0-9a-f-]{36}|[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/assets/\d+/[0-9a-f-]{36})")
MAX_ASSET_BYTES = 25 * 1024 * 1024
IMAGE_TYPE_PREFIX = "image/"
MERGE_OPTIONS_QUERY = """
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod deleteBranchOnMerge
    pullRequest(number: $number) {
      state isDraft mergeable mergeStateStatus reviewDecision headRefOid headRefName
      headRepository { nameWithOwner }
      statusCheckRollup { state }
      mergeTitle: viewerMergeHeadlineText(mergeType: MERGE)
      mergeMessage: viewerMergeBodyText(mergeType: MERGE)
      squashTitle: viewerMergeHeadlineText(mergeType: SQUASH)
      squashMessage: viewerMergeBodyText(mergeType: SQUASH)
    }
  }
}
"""
METHOD_ALLOWED_FIELDS = {MergeMethod.MERGE: "mergeCommitAllowed", MergeMethod.SQUASH: "squashMergeAllowed", MergeMethod.REBASE: "rebaseMergeAllowed"}
EDITABLE_METHODS = (MergeMethod.MERGE, MergeMethod.SQUASH)
REVIEW_BLOCKERS = {
    "CHANGES_REQUESTED": "A reviewer requested changes.",
    "REVIEW_REQUIRED": "An approving review is required.",
}
CHECK_BLOCKERS = {
    "FAILURE": "Some checks are failing.",
    "ERROR": "Some checks are failing.",
    "PENDING": "Some checks have not finished yet.",
    "EXPECTED": "Some required checks have not run yet.",
}
CONFLICTS_BLOCKER = "This branch has conflicts with the base branch that must be resolved."
BEHIND_BLOCKER = "This branch is out of date with the base branch."
DRAFT_BLOCKER = "This pull request is still a draft."
PROTECTION_BLOCKER = "The branch protection rules of the base branch block merging."
STACKS_API_VERSION_HEADER = "X-GitHub-Api-Version: 2026-03-10"
STACKED_MERGE_REFUSAL = re.compile(r"stacked PRs.*asynchronous merge", re.IGNORECASE | re.DOTALL)
ASYNC_MERGE_FIRST_POLL_SECONDS = 1.0
ASYNC_MERGE_MAX_POLL_SECONDS = 10.0
ASYNC_MERGE_TIMEOUT_SECONDS = 90.0
ASYNC_MERGE_PENDING = "pending"
ASYNC_MERGE_FAILED = "failed"
ASYNC_MERGE_DONE = {"merged": MergeStatus.MERGED, "enqueued": MergeStatus.ENQUEUED}
ASYNC_MERGE_UUID = re.compile(r"[A-Za-z0-9-]+")
CONFLICT = 409
NOT_FOUND = 404
ASYNC_MERGE_UNAVAILABLE = "GitHub merges this stacked pull request only through its asynchronous merge API, which is not available for this repository."
ASYNC_MERGE_STILL_RUNNING = (
    "GitHub is still merging this stacked pull request in the background. Check the pull request on GitHub and sync the review once it is merged."
)

PULL_EVENTS = (
    "com.github.pull_request.head.changed.v1",
    "com.github.pull_request.review.submitted.v1",
    "com.github.pull_request.state.changed.v1",
)
LISTEN_TIMEOUT = "6h"

type JsonObject = dict[str, Any]


class GitHubAdapter:
    provider: str = PROVIDER
    clock: Clock = SystemClock()
    _viewer: str | None = None

    def __init__(self) -> None:
        self._writes = threading.Lock()
        self._next_write_at = 0.0
        self._blocked_until = 0.0

    def status(self) -> ForgeStatus:
        if shutil.which(GH) is None:
            return ForgeStatus(available=False, authenticated=False, message="The GitHub CLI (gh) is not installed. Install it from https://cli.github.com.")
        result = self._run(["auth", "status"], check=False)
        if result.returncode != 0:
            return ForgeStatus(available=True, authenticated=False, message="gh is not logged in. Run `gh auth login` in a terminal.")
        return ForgeStatus(available=True, authenticated=True, message="gh is ready")

    def viewer(self) -> str:
        if self._viewer is None:
            self._viewer = _login(self._json(["api", "user"]))
        return self._viewer

    def repository_for(self, remote_url: str) -> str | None:
        for pattern in REMOTE_PATTERNS:
            match = pattern.match(remote_url.strip())
            if match and REPOSITORY_NAME.fullmatch(match["repo"]):
                return match["repo"]
        return None

    def find_pull_requests(self, repository: str, head_branch: str, base_branch: str) -> list[PullRequest]:
        args = ["pr", "list", "--repo", _repo(repository), "--state", "open", "--head", head_branch, "--base", base_branch, "--json", PR_FIELDS]
        return [_pull_request(item) for item in self._json(args)]

    def open_pull_requests(self, repository: str) -> list[PullRequest]:
        owner, name = _repo(repository).split("/")
        response = self._graphql(OPEN_PULLS_QUERY, owner=owner, name=name, limit=PR_LIST_LIMIT)
        try:
            nodes: list[JsonObject] = response["data"]["repository"]["pullRequests"]["nodes"]
            for node in nodes:
                self._add_remaining_threads(owner, name, node)
        except (KeyError, TypeError) as error:
            raise ForgeError(f"GitHub did not return the pull requests of {repository}") from error
        return [_pull_request(node) for node in nodes]

    def _add_remaining_threads(self, owner: str, name: str, node: JsonObject) -> None:
        threads: JsonObject = node.get("reviewThreads") or {}
        info: JsonObject = threads.get("pageInfo") or {}
        if not info.get("hasNextPage"):
            return
        number, cursor = int(node["number"]), str(info["endCursor"])
        pages = self._graphql(OPEN_PULL_THREADS_QUERY, "--paginate", "--slurp", owner=owner, name=name, number=number, endCursor=cursor)
        remaining = [thread for page in pages for thread in _nodes(page["data"]["repository"]["pullRequest"]["reviewThreads"])]
        node["reviewThreads"] = {"nodes": [*_nodes(threads), *remaining]}

    def pull_request(self, repository: str, number: int) -> PullRequest:
        return _pull_request(self._json(["pr", "view", str(number), "--repo", _repo(repository), "--json", f"{PR_FIELDS},reviews"]))

    def diff_ranges(self, repository: str, number: int) -> dict[str, LineRanges]:
        files = self._paginated(f"repos/{_repo(repository)}/pulls/{number}/files")
        return {item["filename"]: parse_patch_ranges(item.get("patch") or "") for item in files}

    def submit_review(self, repository: str, number: int, submission: ReviewSubmission) -> SubmittedReview:
        payload: JsonObject = {
            "commit_id": submission.commit_id,
            "body": submission.body,
            "comments": [_inline_payload(item) for item in submission.comments],
            "event": submission.event.value,
        }
        endpoint = f"repos/{_repo(repository)}/pulls/{number}/reviews"
        try:
            review = self._write(["api", "--method", "POST", endpoint, "--input", "-"], payload, created=max(len(submission.comments), 1))
        except UnknownOutcomeError as error:
            review = self._created_review(endpoint, submission, error)
        review_id = f"{REVIEW_PREFIX}{review['id']}" if "id" in review else None
        if not submission.comments:
            return SubmittedReview(review.get("html_url"), [], review_id)
        try:
            comments = self._paginated(f"{endpoint}/{review['id']}/comments")
        except ForgeError:
            comments = []
        return SubmittedReview(review.get("html_url"), _match_comments(submission, comments), review_id)

    def _created_review(self, endpoint: str, submission: ReviewSubmission, failure: UnknownOutcomeError) -> JsonObject:
        reason = str(failure).rstrip(".")
        try:
            viewer = self.viewer()
            own = [item for item in self._paginated(endpoint) if _login(item.get("user")) == viewer]
            if own and _is_submission(own[-1], submission) and _same_comments(submission, self._paginated(f"{endpoint}/{own[-1]['id']}/comments")):
                return own[-1]
        except ForgeError as error:
            raise ForgeError(f"{reason}. Bussola could not check if the review was created: look at the pull request before sending it again.") from error
        raise ForgeError(f"{reason}. The review is not on the pull request: send it again.") from failure

    def create_file_comment(self, repository: str, number: int, commit_id: str, path: str, body: str) -> RemoteComment:
        payload = {"body": body, "commit_id": commit_id, "path": path, "subject_type": "file"}
        return _remote(self._write(["api", "--method", "POST", f"repos/{_repo(repository)}/pulls/{number}/comments", "--input", "-"], payload))

    def reply(self, repository: str, number: int, remote_id: str, body: str) -> RemoteComment:
        endpoint = f"repos/{_repo(repository)}/pulls/{number}/comments/{_numeric(remote_id)}/replies"
        return _remote(self._write(["api", "--method", "POST", endpoint, "--input", "-"], {"body": body}))

    def update_comment(self, repository: str, remote_id: str, body: str) -> None:
        self._write(["api", "--method", "PATCH", f"repos/{_repo(repository)}/pulls/comments/{_numeric(remote_id)}", "--input", "-"], {"body": body})

    def pull_request_conversation(self, repository: str, number: int, cursor: str | None = None) -> Conversation:
        owner, name = _repo(repository).split("/")
        fetched_at = datetime.now(UTC)
        reader = ConversationReader(self._graphql, self._paginated, PullAddress(owner, name, number), fetched_at)
        try:
            read = reader.read(cursor)
        except (KeyError, TypeError, IndexError) as error:
            raise ForgeError(f"GitHub did not return the comments of pull request #{number}") from error
        notes = sorted(read.notes, key=lambda note: note.created_at)
        return Conversation(read.viewer, _pull_request(read.pull), notes, read.threads, read.partial, fetched_at, read.edits, read.cursor)

    def pull_request_stack(self, repository: str, number: int) -> PullRequestStack | None:
        owner, name = _repo(repository).split("/")
        result = self._run(_graphql_args(PULL_STACK_QUERY, (), {"owner": owner, "name": name, "number": number}), check=False)
        if result.returncode != 0:
            message = result.stderr.decode(errors="replace").strip()
            if STACKS_UNSUPPORTED.search(message):
                return None
            raise ForgeError(message or "gh api graphql failed")
        try:
            stack: JsonObject | None = _decode(result.stdout, ["api"])["data"]["repository"]["pullRequest"]["stack"]
            return _pull_stack(stack) if stack else None
        except (KeyError, TypeError, ValueError) as error:
            raise ForgeError(f"GitHub did not return the stack of pull request #{number}") from error

    def set_thread_resolved(self, thread_id: str, resolved: bool) -> None:
        mutation = RESOLVE_THREAD_MUTATION if resolved else UNRESOLVE_THREAD_MUTATION
        self._graphql(mutation, threadId=thread_id)

    def file_views(self, repository: str, number: int) -> FileViews:
        owner, name = _repo(repository).split("/")
        pages = self._graphql(FILE_VIEWS_QUERY, "--paginate", "--slurp", owner=owner, name=name, number=number)
        try:
            pulls = [page["data"]["repository"]["pullRequest"] for page in pages]
            files = [pull["files"]["nodes"] for pull in pulls]
            viewed = {str(item["path"]): item.get("viewerViewedState") == VIEWED_STATE for nodes in files for item in nodes}
            return FileViews(str(pulls[0]["id"]), str(pulls[0]["headRefOid"]), viewed)
        except (KeyError, TypeError, IndexError) as error:
            raise ForgeError(f"GitHub did not return the files of pull request #{number}") from error

    def set_files_viewed(self, pull_id: str, paths: Sequence[str], viewed: bool) -> dict[str, str]:
        mutation_name = "markFileAsViewed" if viewed else "unmarkFileAsViewed"
        declarations = "".join(f", $p{index}: String!" for index in range(len(paths)))
        fields = "\n  ".join(FILE_VIEWED_FIELD.format(index=index, mutation=mutation_name) for index in range(len(paths)))
        mutation = f"mutation($pullRequestId: ID!{declarations}) {{\n  {fields}\n}}"
        variables: dict[str, str | int] = {"pullRequestId": pull_id, **{f"p{index}": path for index, path in enumerate(paths)}}
        result = self._run(_graphql_args(mutation, (), variables), check=False)
        if result.returncode == 0:
            return {}
        failed = _failed_fields(result.stdout, paths)
        if not failed:
            raise ForgeError(result.stderr.decode(errors="replace").strip() or "gh api graphql failed")
        return failed

    def mention_candidates(self, repository: str, number: int | None) -> list[str]:
        owner, name = _repo(repository).split("/")
        if number is None:
            response = self._graphql(COLLABORATORS_QUERY, owner=owner, name=name)
        else:
            response = self._graphql(PARTICIPANTS_QUERY, owner=owner, name=name, number=number)
        try:
            data: JsonObject = response["data"]["repository"]
        except (KeyError, TypeError) as error:
            raise ForgeError(f"GitHub did not return the people of {repository}") from error
        return list(
            dict.fromkeys(login for login in [*_participants(data.get("pullRequest") or {}), *map(_login, _nodes(data.get("assignableUsers")))] if login)
        )

    def listen(self, repository: str, number: int, on_signal: Callable[[PullSignal], None]) -> EventListener:
        url = f"https://github.com/{_repo(repository)}/pull/{number}"
        command = [GH, "event", "listen", "--resource", url, "--event", ",".join(PULL_EVENTS), "--follow", "--timeout", LISTEN_TIMEOUT]
        return EventListener(command, GH_ENV, on_signal)

    def can_reply(self, remote_id: str | None) -> bool:
        return remote_id is not None and remote_id.isdigit()

    def note_source(self, remote_id: str) -> NoteSource | None:
        if remote_id.startswith(ISSUE_COMMENT_PREFIX):
            return NoteSource.COMMENTS
        if remote_id.startswith(REVIEW_PREFIX):
            return NoteSource.REVIEWS
        return NoteSource.THREADS if remote_id.isdigit() else None

    def download_asset(self, url: str) -> Asset:
        if not ASSET_URL.fullmatch(url):
            raise InvalidRequestError("Only GitHub attachment links can be downloaded")
        token = self._run(["auth", "token"]).stdout.decode().strip()
        request = urllib.request.Request(url)
        request.add_unredirected_header("Authorization", f"Bearer {token}")
        try:
            with open_url(request, GH_TIMEOUT_SECONDS) as response:
                content_type: str = response.headers.get_content_type()
                data: bytes = response.read(MAX_ASSET_BYTES + 1)
        except (urllib.error.URLError, TimeoutError) as error:
            raise ForgeError(f"Could not download {url}: {error}") from error
        if len(data) > MAX_ASSET_BYTES or not content_type.startswith(IMAGE_TYPE_PREFIX):
            raise ForgeError(f"{url} is not an image bussola can show")
        return Asset(content_type, data)

    def merge_options(self, repository: str, number: int) -> MergeOptions:
        owner, name = _repo(repository).split("/")
        response = self._graphql(MERGE_OPTIONS_QUERY, owner=owner, name=name, number=number)
        try:
            settings: JsonObject = response["data"]["repository"]
            pull: JsonObject = settings["pullRequest"]
            options = _merge_options(settings, pull)
        except (KeyError, TypeError) as error:
            raise ForgeError(f"GitHub did not return the merge settings of pull request #{number}") from error
        return replace(options, stacked=self._is_stacked(repository, number))

    def _is_stacked(self, repository: str, number: int) -> bool:
        result = self._run(["api", f"repos/{_repo(repository)}/pulls/{number}", "-H", STACKS_API_VERSION_HEADER], check=False)
        return result.returncode == 0 and bool(_json_object(result.stdout).get("stack"))

    def merge_pull_request(self, repository: str, number: int, request: MergeRequest) -> MergeStatus:
        payload: JsonObject = {"merge_method": request.method.value, "sha": request.head_sha}
        if request.method in EDITABLE_METHODS:
            payload["commit_message"] = request.message
            if request.title.strip():
                payload["commit_title"] = request.title
        endpoint = f"repos/{_repo(repository)}/pulls/{number}/merge"
        result = self._run(["api", "--method", "PUT", endpoint, "--input", "-"], payload=payload, check=False)
        if result.returncode == 0:
            return MergeStatus.MERGED
        message = result.stderr.decode(errors="replace").strip()
        if parse_response(b"", message).status == FORBIDDEN and STACKED_MERGE_REFUSAL.search(message):
            return self._merge_async(f"{endpoint}-async", payload)
        raise ForgeError(message or "gh api failed")

    def _merge_async(self, endpoint: str, payload: JsonObject) -> MergeStatus:
        answer = self._async_merge_call(["--method", "PUT", endpoint, "--input", "-"], payload)
        deadline = self.clock.monotonic() + ASYNC_MERGE_TIMEOUT_SECONDS
        delay = ASYNC_MERGE_FIRST_POLL_SECONDS
        uuid = ""
        while (status := str(answer.get("status") or "")) == ASYNC_MERGE_PENDING:
            if not (uuid := _async_merge_uuid(answer) or uuid):
                raise ForgeError("GitHub accepted the merge but did not say how to follow it. Check the pull request on GitHub.")
            remaining = deadline - self.clock.monotonic()
            if remaining <= 0:
                raise ForgeError(ASYNC_MERGE_STILL_RUNNING)
            self.clock.sleep(min(delay, remaining))
            delay = min(delay * 2, ASYNC_MERGE_MAX_POLL_SECONDS)
            answer = self._async_merge_call([f"{endpoint}/{uuid}"], None)
        if status in ASYNC_MERGE_DONE:
            return ASYNC_MERGE_DONE[status]
        raise ForgeError(_async_merge_message(answer) or f"GitHub did not merge the pull request (status {status or 'unknown'})")

    def _async_merge_call(self, args: list[str], payload: JsonObject | None) -> JsonObject:
        result = self._run(["api", *args, "-H", STACKS_API_VERSION_HEADER, "--include"], payload=payload, check=False)
        message = result.stderr.decode(errors="replace").strip()
        response = parse_response(result.stdout, message)
        answer = _json_object(response.body)
        if response.status == CONFLICT and _async_merge_uuid(answer):
            return {"status": ASYNC_MERGE_PENDING, **answer}
        if result.returncode == 0 or answer.get("status") == ASYNC_MERGE_FAILED:
            return answer
        if response.status == NOT_FOUND:
            raise ForgeError(ASYNC_MERGE_UNAVAILABLE)
        raise ForgeError(message or "gh api failed")

    def delete_branch(self, branch: HeadBranch) -> None:
        ref = urllib.parse.quote(branch.name, safe="/")
        self._run(["api", "--method", "DELETE", f"repos/{_repo(branch.repository)}/git/refs/heads/{ref}"])

    def _graphql(self, query: str, *flags: str, **variables: str | int) -> Any:
        return self._json(_graphql_args(query, flags, variables))

    def _paginated(self, endpoint: str) -> list[JsonObject]:
        pages: list[list[JsonObject]] = self._json(["api", "--paginate", "--slurp", endpoint])
        return [item for page in pages for item in page]

    def _json(self, args: list[str], payload: JsonObject | None = None) -> Any:
        return _decode(self._run(args, payload=payload).stdout, args)

    def _write(self, args: list[str], payload: JsonObject, created: int = 1) -> Any:
        with self._writes:
            for attempt in range(RATE_LIMIT_RETRIES + 1):
                self._wait_for_turn()
                result = self._run([*args, "--include"], payload=payload, check=False)
                message = result.stderr.decode(errors="replace").strip()
                response = parse_response(result.stdout, message)
                if result.returncode == 0:
                    self._next_write_at = self.clock.monotonic() + with_jitter(SECONDS_PER_CREATED_ITEM * created, self.clock)
                    return _decode_written(response.body, args)
                if not is_rate_limited(response, message):
                    raise _failure(args, message, response.status)
                delay = with_jitter(retry_delay(response.headers, attempt, self.clock.time()), self.clock)
                if attempt == RATE_LIMIT_RETRIES or delay > MAX_RATE_LIMIT_WAIT_SECONDS:
                    self._blocked_until = self.clock.monotonic() + delay
                    raise RateLimitError(rate_limit_message(delay))
                self.clock.sleep(delay)
            raise RateLimitError(rate_limit_message(MAX_RATE_LIMIT_WAIT_SECONDS))

    def _wait_for_turn(self) -> None:
        now = self.clock.monotonic()
        if now < self._blocked_until:
            raise RateLimitError(rate_limit_message(self._blocked_until - now))
        if now < self._next_write_at:
            self.clock.sleep(self._next_write_at - now)

    def _run(self, args: list[str], *, payload: JsonObject | None = None, check: bool = True) -> subprocess.CompletedProcess[bytes]:
        executable = shutil.which(GH)
        if executable is None:
            raise ForgeError("The GitHub CLI (gh) is not installed")
        stdin = json.dumps(payload).encode() if payload is not None else None
        try:
            result = subprocess.run(
                [executable, *args], input=stdin, capture_output=True, check=False, timeout=GH_TIMEOUT_SECONDS, env={**os.environ, **GH_ENV}
            )
        except subprocess.TimeoutExpired as error:
            raise UnknownOutcomeError("gh did not answer in time") from error
        if check and result.returncode != 0:
            raise _failure(args, result.stderr.decode(errors="replace").strip())
        return result


def _failure(args: list[str], message: str, status: int | None = None) -> ForgeError:
    unreadable = UNREADABLE_REPLY.search(message) is not None
    if unreadable:
        answer = f"answered HTTP {status} with" if status is not None else "sent"
        message = f"GitHub {answer} an empty or unreadable reply."
    refused = status is not None and BAD_REQUEST <= status < SERVER_ERROR
    if not refused and (unreadable or (status is not None and status >= SERVER_ERROR)):
        return UnknownOutcomeError(message)
    return ForgeError(message or f"gh {args[0]} failed")


def _decode_written(output: bytes, args: list[str]) -> JsonObject:
    try:
        written: JsonObject | None = _decode(output, args)
    except ForgeError as error:
        raise UnknownOutcomeError(str(error)) from error
    if written is None:
        raise UnknownOutcomeError("GitHub sent an empty or unreadable reply.")
    return written


def _decode(output: bytes, args: list[str]) -> Any:
    try:
        return json.loads(output or b"null")
    except json.JSONDecodeError as error:
        raise ForgeError(f"Unexpected output from gh {args[0]}") from error


def open_url(request: urllib.request.Request, timeout: float) -> Any:
    return urllib.request.build_opener().open(request, timeout=timeout)


def parse_patch_ranges(patch: str) -> LineRanges:
    right: list[tuple[int, int]] = []
    left: list[tuple[int, int]] = []
    for match in HUNK_HEADER.finditer(patch):
        old_start, new_start = int(match["old"]), int(match["new"])
        old_count = int(match["old_count"]) if match["old_count"] is not None else 1
        new_count = int(match["new_count"]) if match["new_count"] is not None else 1
        if new_count:
            right.append((new_start, new_start + new_count - 1))
        if old_count:
            left.append((old_start, old_start + old_count - 1))
    return LineRanges(tuple(right), tuple(left))


def _graphql_args(query: str, flags: Sequence[str], variables: dict[str, str | int]) -> list[str]:
    args = ["api", "graphql", *flags, "-f", f"query={query}"]
    for name, value in variables.items():
        args += ["-F" if isinstance(value, int) else "-f", f"{name}={value}"]
    return args


def _failed_fields(output: bytes, paths: Sequence[str]) -> dict[str, str]:
    try:
        errors: list[JsonObject] = json.loads(output or b"null")["errors"]
    except (json.JSONDecodeError, KeyError, TypeError):
        return {}
    fields = {f"f{index}": path for index, path in enumerate(paths)}
    failed: dict[str, str] = {}
    for error in errors:
        location: list[str] = error.get("path") or []
        if not location or location[0] not in fields:
            return {}
        failed[fields[location[0]]] = str(error.get("message") or "GitHub refused the change")
    return failed


def _merge_options(settings: JsonObject, pull: JsonObject) -> MergeOptions:
    methods = tuple(method for method, field in METHOD_ALLOWED_FIELDS.items() if settings.get(field))
    preferred = str(settings.get("viewerDefaultMergeMethod") or "").lower()
    default = next((method for method in methods if method == preferred), methods[0] if methods else None)
    texts = {
        method: CommitText(str(pull.get(f"{method}Title") or ""), str(pull.get(f"{method}Message") or "")) for method in EDITABLE_METHODS if method in methods
    }
    head_repository: JsonObject = pull.get("headRepository") or {}
    head = HeadBranch(str(head_repository["nameWithOwner"]), str(pull["headRefName"])) if head_repository else None
    return MergeOptions(
        head_sha=str(pull["headRefOid"]),
        methods=methods,
        default_method=default,
        commit_texts=texts,
        blockers=_merge_blockers(pull),
        branch_deletion=_branch_deletion(settings, head),
        head_branch=head,
    )


def _json_object(output: bytes) -> JsonObject:
    try:
        return _as_object(json.loads(output or b"null"))
    except json.JSONDecodeError:
        return {}


def _as_object(value: Any) -> JsonObject:
    return cast(JsonObject, value) if isinstance(value, dict) else {}


def _async_merge_details(answer: JsonObject) -> JsonObject:
    return _as_object(answer.get("details"))


def _async_merge_uuid(answer: JsonObject) -> str:
    uuid = str(_async_merge_details(answer).get("uuid") or answer.get("uuid") or "")
    return uuid if ASYNC_MERGE_UUID.fullmatch(uuid) else ""


def _async_merge_message(answer: JsonObject) -> str:
    return str(_async_merge_details(answer).get("message") or answer.get("message") or "")


def _merge_blockers(pull: JsonObject) -> tuple[str, ...]:
    state = str(pull.get("state") or "")
    if state != "OPEN":
        return (f"This pull request is {state.lower()}.",)
    status = pull.get("mergeStateStatus")
    blockers: list[str] = []
    if pull.get("isDraft"):
        blockers.append(DRAFT_BLOCKER)
    if pull.get("mergeable") == "CONFLICTING" or status == "DIRTY":
        blockers.append(CONFLICTS_BLOCKER)
    if status == "BEHIND":
        blockers.append(BEHIND_BLOCKER)
    if status == "BLOCKED":
        rollup: JsonObject = pull.get("statusCheckRollup") or {}
        found = (REVIEW_BLOCKERS.get(str(pull.get("reviewDecision"))), CHECK_BLOCKERS.get(str(rollup.get("state"))))
        reasons = [reason for reason in found if reason]
        if not reasons and not blockers:
            reasons = [PROTECTION_BLOCKER]
        blockers += reasons
    return tuple(blockers)


def _branch_deletion(settings: JsonObject, head: HeadBranch | None) -> BranchDeletion:
    if head is None:
        return BranchDeletion.UNAVAILABLE
    if settings.get("deleteBranchOnMerge") and head.repository.lower() == str(settings.get("nameWithOwner") or "").lower():
        return BranchDeletion.AUTOMATIC
    return BranchDeletion.OPTIONAL


def _nodes(connection: JsonObject | None) -> list[JsonObject]:
    return list((connection or {}).get("nodes") or [])


def _participants(pull: JsonObject) -> list[str]:
    reviewers = [_login(request.get("requestedReviewer")) for request in _nodes(pull.get("reviewRequests"))]
    return [_login(pull.get("author")), *reviewers, *map(_login, _nodes(pull.get("participants")))]


def _inline_payload(item: InlineComment) -> JsonObject:
    payload: JsonObject = {"path": item.path, "line": item.line, "side": item.side.value, "body": item.body}
    if item.start_line is not None and item.start_line != item.line:
        payload.update(start_line=item.start_line, start_side=item.side.value)
    return payload


def _is_submission(review: JsonObject, submission: ReviewSubmission) -> bool:
    return (
        review.get("state") == REVIEW_STATES[submission.event]
        and review.get("commit_id") == submission.commit_id
        and _normalized(review.get("body")) == _normalized(submission.body)
    )


def _same_comments(submission: ReviewSubmission, remote: list[JsonObject]) -> bool:
    sent = sorted((item.path, _normalized(item.body)) for item in submission.comments)
    return sent == sorted((str(item.get("path")), _normalized(item.get("body"))) for item in remote)


def _normalized(body: str | None) -> str:
    return (body or "").replace("\r\n", "\n").strip()


def _match_comments(submission: ReviewSubmission, remote: list[JsonObject]) -> list[RemoteComment]:
    available = list(remote)
    matched: list[RemoteComment] = []
    for item in submission.comments:
        found = next((candidate for candidate in available if candidate.get("path") == item.path and candidate.get("body") == item.body), None)
        if found is None:
            matched.append(RemoteComment(None, None))
            continue
        available.remove(found)
        matched.append(_remote(found))
    return matched


def _pull_request(item: JsonObject) -> PullRequest:
    return PullRequest(
        number=item["number"],
        title=item.get("title", ""),
        url=item.get("url", ""),
        head_sha=item["headRefOid"],
        head_ref=item.get("headRefName", ""),
        base_ref=item.get("baseRefName", ""),
        author=_login(item.get("author")),
        state=item.get("state", "OPEN"),
        is_draft=bool(item.get("isDraft", False)),
        is_cross_repository=bool(item.get("isCrossRepository", False)),
        comment_count=_comment_count(item),
        unresolved_threads=sum(1 for thread in _nodes(item.get("reviewThreads")) if not thread.get("isResolved", False)),
        body=str(item.get("body") or ""),
        reviews=_reviews(item.get("reviews")),
        approval=_approval(item),
    )


def _approval(item: JsonObject) -> PullApproval | None:
    decisions = {item.get("reviewDecision")} - {None, ""} or {review.get("state") for review in _nodes(item.get("latestOpinionatedReviews"))}
    if "CHANGES_REQUESTED" in decisions:
        return PullApproval.CHANGES_REQUESTED
    return PullApproval.APPROVED if "APPROVED" in decisions else None


def _reviews(reviews: list[JsonObject] | JsonObject | None) -> tuple[PullRequestReview, ...]:
    items = reviews if isinstance(reviews, list) else _nodes(reviews)
    return tuple(PullRequestReview(_login(item.get("author")), str(item["submittedAt"])) for item in items if item.get("submittedAt"))


def _total(connection: JsonObject | None) -> int:
    return int(connection.get("totalCount", 0)) if connection else 0


def _comment_count(item: JsonObject) -> int:
    return _total(item.get("comments")) + sum(_total(thread.get("comments")) for thread in _nodes(item.get("reviewThreads")))


def _login(author: JsonObject | None) -> str:
    return str(author.get("login", "")) if author else ""


def _remote(item: JsonObject) -> RemoteComment:
    return RemoteComment(str(item["id"]) if "id" in item else None, item.get("html_url"))


def _repo(repository: str) -> str:
    if not REPOSITORY_NAME.fullmatch(repository):
        raise ForgeError(f"Not a GitHub repository name: {repository!r}")
    return repository


def _numeric(remote_id: str) -> str:
    if not remote_id.isdigit():
        raise ForgeError(f"Not a GitHub comment id: {remote_id!r}")
    return remote_id


def _pull_stack(stack: JsonObject) -> PullRequestStack:
    entries = [entry for entry in _nodes(stack.get("entries")) if entry.get("pullRequest")]
    pulls = sorted((_stacked_pull(entry) for entry in entries), key=lambda pull: pull.position)
    return PullRequestStack(int(stack["number"]), tuple(pulls))


def _stacked_pull(entry: JsonObject) -> StackedPullRequest:
    pull: JsonObject = entry["pullRequest"]
    return StackedPullRequest(
        int(pull["number"]), str(pull.get("title") or ""), str(pull.get("url") or ""), str(pull.get("state") or ""), int(entry["position"])
    )
