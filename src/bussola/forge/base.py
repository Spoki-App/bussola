from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Protocol


class ForgeError(Exception):
    pass


class RateLimitError(ForgeError):
    pass


class UnknownOutcomeError(ForgeError):
    pass


class ReviewEvent(StrEnum):
    COMMENT = "COMMENT"
    APPROVE = "APPROVE"
    REQUEST_CHANGES = "REQUEST_CHANGES"


class DiffSide(StrEnum):
    RIGHT = "RIGHT"
    LEFT = "LEFT"


class NoteSource(StrEnum):
    COMMENTS = "comments"
    REVIEWS = "reviews"
    THREADS = "threads"


@dataclass(frozen=True)
class ForgeStatus:
    available: bool
    authenticated: bool
    message: str


@dataclass(frozen=True)
class PullRequestReview:
    author: str
    submitted_at: str


class PullApproval(StrEnum):
    APPROVED = "approved"
    CHANGES_REQUESTED = "changes_requested"


@dataclass(frozen=True)
class PullRequest:
    number: int
    title: str
    url: str
    head_sha: str
    head_ref: str
    base_ref: str
    author: str = ""
    state: str = "OPEN"
    is_draft: bool = False
    is_cross_repository: bool = False
    comment_count: int = 0
    unresolved_threads: int = 0
    body: str = ""
    reviews: tuple[PullRequestReview, ...] = ()
    approval: PullApproval | None = None

    def reviewed_at(self, login: str | None) -> str | None:
        if not login:
            return None
        return max((review.submitted_at for review in self.reviews if review.author == login), default=None)


@dataclass(frozen=True)
class StackedPullRequest:
    number: int
    title: str
    url: str
    state: str
    position: int


@dataclass(frozen=True)
class PullRequestStack:
    number: int
    pulls: tuple[StackedPullRequest, ...]


@dataclass(frozen=True)
class LineRanges:
    right: tuple[tuple[int, int], ...] = ()
    left: tuple[tuple[int, int], ...] = ()

    def contains(self, side: DiffSide, line: int, end_line: int | None = None) -> bool:
        ranges = self.right if side == DiffSide.RIGHT else self.left
        last = line if end_line is None else end_line
        return any(start <= line and last <= end for start, end in ranges)


@dataclass(frozen=True)
class InlineComment:
    path: str
    line: int
    side: DiffSide
    body: str
    start_line: int | None = None


@dataclass(frozen=True)
class ReviewSubmission:
    commit_id: str
    body: str
    comments: list[InlineComment] = field(default_factory=list)
    event: ReviewEvent = ReviewEvent.COMMENT


@dataclass(frozen=True)
class RemoteComment:
    remote_id: str | None
    url: str | None


@dataclass(frozen=True)
class SubmittedReview:
    url: str | None
    comments: list[RemoteComment]
    remote_id: str | None = None


@dataclass(frozen=True)
class RemoteNote:
    remote_id: str
    author: str
    body: str
    created_at: str
    url: str


@dataclass(frozen=True)
class RemoteThread:
    path: str
    line: int | None
    start_line: int | None
    side: DiffSide
    resolved: bool
    comments: list[RemoteNote]
    remote_id: str = ""
    root_id: str = ""
    outdated: bool = False


@dataclass(frozen=True)
class Conversation:
    viewer: str
    pull: PullRequest
    notes: list[RemoteNote]
    threads: list[RemoteThread]
    partial: frozenset[NoteSource]
    fetched_at: datetime
    edits: list[RemoteNote] = field(default_factory=list)
    cursor: str | None = None


@dataclass(frozen=True)
class FileViews:
    remote_id: str
    head_sha: str
    viewed: dict[str, bool]


@dataclass(frozen=True)
class Asset:
    content_type: str
    data: bytes


class MergeMethod(StrEnum):
    MERGE = "merge"
    SQUASH = "squash"
    REBASE = "rebase"


class MergeStatus(StrEnum):
    MERGED = "merged"
    ENQUEUED = "enqueued"


class BranchDeletion(StrEnum):
    OPTIONAL = "optional"
    AUTOMATIC = "automatic"
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True)
class CommitText:
    title: str
    message: str


@dataclass(frozen=True)
class HeadBranch:
    repository: str
    name: str


@dataclass(frozen=True)
class MergeOptions:
    head_sha: str
    methods: tuple[MergeMethod, ...]
    default_method: MergeMethod | None
    commit_texts: dict[MergeMethod, CommitText]
    blockers: tuple[str, ...]
    branch_deletion: BranchDeletion
    head_branch: HeadBranch | None
    stacked: bool = False


@dataclass(frozen=True)
class MergeRequest:
    method: MergeMethod
    head_sha: str
    title: str = ""
    message: str = ""


class PullSignal(StrEnum):
    LISTENING = "listening"
    CHANGED = "changed"
    SILENT = "silent"
    UNSUPPORTED = "unsupported"


class PullListener(Protocol):
    def stop(self) -> None: ...


class ForgeAdapter(Protocol):
    provider: str

    def status(self) -> ForgeStatus: ...
    def viewer(self) -> str: ...
    def repository_for(self, remote_url: str) -> str | None: ...
    def find_pull_requests(self, repository: str, head_branch: str, base_branch: str) -> list[PullRequest]: ...
    def open_pull_requests(self, repository: str) -> list[PullRequest]: ...
    def pull_request(self, repository: str, number: int) -> PullRequest: ...
    def diff_ranges(self, repository: str, number: int) -> dict[str, LineRanges]: ...
    def submit_review(self, repository: str, number: int, submission: ReviewSubmission) -> SubmittedReview: ...
    def create_file_comment(self, repository: str, number: int, commit_id: str, path: str, body: str) -> RemoteComment: ...
    def reply(self, repository: str, number: int, remote_id: str, body: str) -> RemoteComment: ...
    def update_comment(self, repository: str, remote_id: str, body: str) -> None: ...
    def pull_request_conversation(self, repository: str, number: int, cursor: str | None = None) -> Conversation: ...
    def pull_request_stack(self, repository: str, number: int) -> PullRequestStack | None: ...
    def set_thread_resolved(self, thread_id: str, resolved: bool) -> None: ...
    def file_views(self, repository: str, number: int) -> FileViews: ...
    def set_files_viewed(self, pull_id: str, paths: Sequence[str], viewed: bool) -> dict[str, str]: ...
    def download_asset(self, url: str) -> Asset: ...
    def mention_candidates(self, repository: str, number: int | None) -> list[str]: ...
    def merge_options(self, repository: str, number: int) -> MergeOptions: ...
    def merge_pull_request(self, repository: str, number: int, request: MergeRequest) -> MergeStatus: ...
    def delete_branch(self, branch: HeadBranch) -> None: ...
    def can_reply(self, remote_id: str | None) -> bool: ...
    def listen(self, repository: str, number: int, on_signal: Callable[[PullSignal], None]) -> PullListener: ...
    def note_source(self, remote_id: str) -> NoteSource | None: ...
