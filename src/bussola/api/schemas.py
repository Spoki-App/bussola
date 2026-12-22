from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from bussola.ai.config import AiOperationConfig
from bussola.forge.base import BranchDeletion, MergeMethod, PullApproval, ReviewEvent
from bussola.navigation.navigator import Origin, Resolver, TargetRole
from bussola.review.ai_review import AiReviewPhase, RunStatus
from bussola.review.comment_checks import CommentVerdict
from bussola.review.descriptions import Impact
from bussola.review.diffs import DiffMode
from bussola.review.rows import LineChange, Side
from bussola.review.scope import ChangeType
from bussola.review.states import ApprovalAction, UnitState
from bussola.review.thread_types import ThreadScope, ThreadStatus
from bussola.units.model import UnitKind

MAX_THREAD_LINES = 500
MAX_CALL_ID_LENGTH = 100
MAX_PASTED_CHARACTERS = 200_000
MAX_CHAT_MESSAGE_CHARACTERS = 20_000
MAX_CHAT_SNIPPETS = 10
MAX_BULK_TARGETS = 10_000

LineRangeIn = Annotated[tuple[int, int], Field(description="Inclusive file line range")]


class AttachmentOut(BaseModel):
    url: str


class HealthOut(BaseModel):
    status: str
    app: str


class ReviewerOut(BaseModel):
    id: int
    email: str
    name: str
    ai: bool = False


class RepoIn(BaseModel):
    path: str = Field(min_length=1)


class RepoOut(BaseModel):
    id: int
    path: str
    name: str
    missing: bool


class RefsOut(BaseModel):
    local: list[str]
    remote: list[str]
    default_base: str | None


class ReviewIn(BaseModel):
    head_ref: str = Field(min_length=1)
    base_ref: str = Field(min_length=1)


class RevisionOut(BaseModel):
    id: int
    number: int
    head_sha: str
    base_sha: str
    merge_base_sha: str
    created_at: datetime


class ReviewPullOut(BaseModel):
    number: int
    title: str | None
    url: str | None
    author: str | None
    state: str | None
    description: str | None = None
    approval: PullApproval | None = None


class ReviewOut(BaseModel):
    id: int
    repo_id: int
    repo_path: str
    repo_name: str
    head_ref: str
    base_ref: str
    latest_revision: RevisionOut | None
    counts: dict[UnitState, int]
    total: int
    approved: int
    open_threads: int
    total_threads: int
    last_session_at: datetime | None
    pull_request: ReviewPullOut | None = None
    pull_request_review: bool = False


class ReviewDetailOut(ReviewOut):
    unsent_comments: int = 0
    comments_to_check: list[str] = []


class LineLengthOut(BaseModel):
    columns: int
    source: str | None


class RefreshIn(BaseModel):
    fetch: bool = False


class RefreshOut(BaseModel):
    revision: RevisionOut
    created: bool
    warning: str | None = None


class UnitOut(BaseModel):
    id: int
    revision_id: int
    path: str
    old_path: str | None
    module: str | None
    kind: str
    qualified_name: str
    state: UnitState
    change_type: ChangeType
    base_changed: bool
    approval_id: str | None
    row_approvable: bool
    rows_total: int
    rows_approved: int
    binary: bool
    image: bool
    todo: bool
    action: ApprovalAction
    open_threads: int
    head_start: int | None
    head_end: int | None


class DiffRowOut(BaseModel):
    change: LineChange
    old_index: int | None
    new_index: int | None
    old_line: int | None
    new_line: int | None
    text: str
    row_hash: str | None
    approved: bool
    selection_id: str | None
    placeholder: bool


class DiffOut(BaseModel):
    unit_id: int
    mode: DiffMode
    available_modes: list[DiffMode]
    approved_text_unavailable: bool
    binary: bool
    unified: str
    rows: list[DiffRowOut]


class CodeRangeIn(BaseModel):
    unit_id: int
    side: Side
    line_offset: int = Field(ge=0)
    line_count: int = Field(ge=1)


class CompareIn(BaseModel):
    left: CodeRangeIn | None = None
    pasted: str | None = Field(default=None, min_length=1, max_length=MAX_PASTED_CHARACTERS)
    right: CodeRangeIn

    @model_validator(mode="after")
    def _one_left_side(self) -> "CompareIn":
        if (self.left is None) == (self.pasted is None):
            raise ValueError("give either left or pasted")
        return self


class CodeRangeOut(BaseModel):
    unit_id: int
    path: str
    qualified_name: str
    kind: str
    side: Side
    line_offset: int
    line_count: int
    first_line: int | None
    last_line: int | None


class MoveOut(BaseModel):
    removed: CodeRangeOut
    added: CodeRangeOut
    similarity: float
    identical: bool


class CompareOut(BaseModel):
    left: CodeRangeOut | None
    right: CodeRangeOut
    identical: bool
    unified: str
    rows: list[DiffRowOut]


class ApprovalIn(BaseModel):
    unit_id: int | None = None
    path: str | None = None
    head_range: LineRangeIn | None = None
    base_range: LineRangeIn | None = None

    @model_validator(mode="after")
    def check_target(self) -> "ApprovalIn":
        if (self.unit_id is None) == (self.path is None):
            raise ValueError("Give exactly one of unit_id or path")
        if self.path is not None and (self.head_range or self.base_range):
            raise ValueError("Line ranges need a unit_id")
        return self


class ApprovalOut(BaseModel):
    id: str
    path: str
    kind: str
    qualified_name: str
    head_hash: str | None
    created_at: datetime
    revoked_at: datetime | None


class RowApprovalOut(BaseModel):
    id: str
    selection_id: str
    side: str
    line_text: str


class ApprovalResultOut(BaseModel):
    approvals: list[ApprovalOut]
    row_approvals: list[RowApprovalOut]


class BulkApprovalIn(BaseModel):
    revision_id: int | None = None
    unit_ids: list[int] = Field(default=[], max_length=MAX_BULK_TARGETS)
    paths: list[str] = Field(default=[], max_length=MAX_BULK_TARGETS)

    @model_validator(mode="after")
    def check_targets(self) -> "BulkApprovalIn":
        if not self.unit_ids and not self.paths:
            raise ValueError("Give at least one unit_id or path")
        return self


class BulkApprovalOut(BaseModel):
    approvals: list[ApprovalOut]
    approved_unit_ids: list[int]
    skipped_unit_ids: list[int]


class BulkRevocationOut(BaseModel):
    approvals: list[ApprovalOut]
    row_approvals: list[RowApprovalOut]
    revoked_unit_ids: list[int]
    skipped_unit_ids: list[int]


class SessionOut(BaseModel):
    id: str
    revision_id: int
    completed_at: datetime


class ThreadIn(BaseModel):
    scope: ThreadScope
    body: str
    unit_id: int | None = None
    path: str | None = None
    side: Side = Side.HEAD
    line_offset: int | None = None
    line_count: int = Field(default=1, ge=1, le=MAX_THREAD_LINES)


class ThreadPatch(BaseModel):
    status: ThreadStatus


class CommentIn(BaseModel):
    body: str


class CommentOut(BaseModel):
    id: str
    thread_id: str
    author: ReviewerOut
    body: str
    created_at: datetime
    edited_at: datetime | None
    deleted: bool
    mine: bool
    remote_url: str | None = None


class ThreadAnchorOut(BaseModel):
    revision_id: int
    line_offset: int | None
    outdated: bool
    unit_id: int | None
    file_line: int | None
    end_file_line: int | None


class ThreadOut(BaseModel):
    id: str
    scope: ThreadScope
    path: str | None
    module: str | None
    kind: str | None
    qualified_name: str | None
    side: Side | None
    status: ThreadStatus
    resolvable: bool
    created_by: ReviewerOut
    created_at: datetime
    line_text: str | None
    line_count: int
    context_before: list[str]
    context_after: list[str]
    outdated: bool
    anchor: ThreadAnchorOut | None
    comments: list[CommentOut]
    can_delete: bool


class ThreadDeletedOut(BaseModel):
    id: str
    deleted: bool


class ForgeStatusOut(BaseModel):
    available: bool
    authenticated: bool
    message: str


class PullRequestOut(BaseModel):
    number: int
    title: str
    url: str
    head_sha: str
    head_ref: str
    base_ref: str
    author: str
    state: str
    is_draft: bool
    comment_count: int
    unresolved_threads: int
    body: str


class ForgeLinkOut(BaseModel):
    provider: str
    repository: str
    pr_number: int


class ForgeOut(BaseModel):
    status: ForgeStatusOut
    repository: str | None
    link: ForgeLinkOut | None
    pull_request: PullRequestOut | None
    candidates: list[PullRequestOut]
    head_matches: bool | None
    error: str | None
    viewer: str | None
    viewer_reviewed_at: str | None


class ForgeLinkIn(BaseModel):
    pr_number: int = Field(gt=0)


class PublishOutcomeOut(BaseModel):
    comment_ids: list[str]
    status: str
    detail: str
    url: str | None


class PublishOut(BaseModel):
    review_url: str | None
    outcomes: list[PublishOutcomeOut]
    stopped: str | None = None


class ReviewSubmitIn(BaseModel):
    event: ReviewEvent
    body: str = Field(default="", max_length=65536)


class ReviewSubmitOut(BaseModel):
    event: ReviewEvent
    published: PublishOut
    unsent_comments: int


class SyncOut(BaseModel):
    refresh: RefreshOut
    published: PublishOut | None
    publish_error: str | None
    unsent_comments: int
    marked_viewed: list[str]
    not_viewed: dict[str, str]
    viewed_error: str | None


class DirectoryEntryOut(BaseModel):
    name: str
    path: str
    is_repo: bool


class DirectoryListingOut(BaseModel):
    path: str
    parent: str | None
    home: str
    is_repo: bool
    entries: list[DirectoryEntryOut]
    truncated: bool


class FoundRepositoryOut(BaseModel):
    name: str
    path: str
    registered: bool


class RepositoryScanOut(BaseModel):
    root: str
    repositories: list[FoundRepositoryOut]
    truncated: bool


class EditorThemeOut(BaseModel):
    id: str
    label: str
    editor: str
    extension: str
    type: str


class PullRequestRowOut(BaseModel):
    pull: PullRequestOut
    review_id: int | None


class PullRequestListOut(BaseModel):
    status: ForgeStatusOut
    repository: str | None
    pulls: list[PullRequestRowOut]


class StackedPullOut(BaseModel):
    number: int
    title: str
    url: str
    position: int
    review_id: int | None


class PullStackOut(BaseModel):
    number: int
    repository: str
    pulls: list[StackedPullOut]


class ConversationSyncOut(BaseModel):
    changes: int
    new_commits: bool
    state: str


class CommitTextOut(BaseModel):
    title: str
    message: str


class MergeOptionsOut(BaseModel):
    head_sha: str
    methods: list[MergeMethod]
    default_method: MergeMethod | None
    commit_texts: dict[MergeMethod, CommitTextOut]
    blockers: list[str]
    branch_deletion: BranchDeletion
    stacked: bool


class MergeIn(BaseModel):
    method: MergeMethod
    head_sha: str = Field(pattern=r"^[0-9a-f]{40}$")
    title: str = Field(default="", max_length=1024)
    message: str = Field(default="", max_length=65536)
    delete_branch: bool = False


class MergeOut(BaseModel):
    state: str
    branch_deleted: bool
    branch_error: str | None
    enqueued: bool


class PullRequestLinkIn(BaseModel):
    url: str = Field(max_length=2048)


class PullSyncOut(BaseModel):
    updated: int
    closed: int
    failed: list[str]


class RevisionSideIn(BaseModel):
    revision_id: int | None = None
    side: Side = Side.HEAD


class SourceFileIn(RevisionSideIn):
    path: str = Field(min_length=1)


class NavigationIn(SourceFileIn):
    line: int = Field(ge=1)
    column: int = Field(ge=0)


class NavigationIndexOut(BaseModel):
    ready: bool


class EnclosingOut(BaseModel):
    kind: UnitKind
    qualified_name: str


class NavigationTargetOut(BaseModel):
    role: TargetRole
    path: str
    line: int
    column: int
    preview: str
    enclosing: EnclosingOut | None
    side: Side
    unit_id: int | None


class ServerHintOut(BaseModel):
    family: str
    language: str
    install: str


class LibrarySourceOut(BaseModel):
    path: str
    line: int


class DocumentationOut(BaseModel):
    qualified_name: str
    package: str
    version: str | None
    url: str | None
    home_url: str | None
    signature: str | None
    language: str
    docstring: str | None
    source: LibrarySourceOut | None


class NavigationOut(BaseModel):
    ready: bool
    symbol: str | None
    origin: Origin | None
    resolver: Resolver
    targets: list[NavigationTargetOut]
    server_hint: ServerHintOut | None
    documentation: DocumentationOut | None


class LibraryFileIn(BaseModel):
    path: str = Field(min_length=1)


class LibraryFileOut(BaseModel):
    path: str
    text: str
    url: None


class SourceFileOut(BaseModel):
    path: str
    side: Side
    commit: str
    text: str
    url: str | None


class AiStatusOut(BaseModel):
    configured: bool
    provider: str | None = None
    label: str | None = None
    model: str | None = None
    endpoint: str | None = None
    api_key_env: str | None = None
    api_key_set: bool = False
    problem: str | None = None
    config_file: str | None = None
    target: str | None = None
    operations: list["AiOperationOut"] = []


class AiRouteOut(BaseModel):
    label: str | None
    model: str | None
    endpoint: str | None


class AiOperationOut(AiOperationConfig):
    key: str
    title: str
    uses: AiRouteOut | None = None
    problem: str | None = None


class AiOperationIn(AiOperationConfig):
    prompt: str | None = None


class AiModelOut(BaseModel):
    id: str
    effort: bool | None = None
    name: str | None = None


class AiModelsOut(BaseModel):
    models: list[AiModelOut] = []
    problem: str | None = None


class AiConfigIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: str | None = None
    model: str | None = None
    endpoint: str | None = None
    api_key_env: str | None = None
    timeout: float | None = None
    max_tokens: int | None = None
    max_code_characters: int | None = None

    @field_validator("provider", "model", "endpoint", "api_key_env")
    @classmethod
    def blank_is_unset(cls, value: str | None) -> str | None:
        return None if value is None else value.strip() or None


class AiConfigOut(BaseModel):
    provider: str | None = None
    model: str | None = None
    endpoint: str | None = None
    api_key_env: str | None = None
    timeout: float | None = None
    max_tokens: int | None = None
    max_code_characters: int | None = None
    config_file: str | None = None
    problem: str | None = None


class AiPromptOut(BaseModel):
    key: str
    default: str
    custom: str | None


class AiPromptsOut(BaseModel):
    prompts: list[AiPromptOut]
    problem: str | None = None


class AiTestOut(BaseModel):
    ok: bool
    message: str
    elapsed_ms: int


class AiCallIn(BaseModel):
    target: str = Field(min_length=1)
    call_id: str = Field(min_length=1, max_length=MAX_CALL_ID_LENGTH)


class DescribeUnitIn(AiCallIn):
    regenerate: bool = False


class AiReviewIn(AiCallIn):
    again: bool = False


class AiChatIn(AiCallIn):
    message: str = Field(min_length=1, max_length=MAX_CHAT_MESSAGE_CHARACTERS)
    snippets: list[CodeRangeIn] = Field(default=[], max_length=MAX_CHAT_SNIPPETS)

    @field_validator("message")
    @classmethod
    def _trimmed(cls, message: str) -> str:
        text = message.strip()
        if not text:
            raise ValueError("must not be blank")
        return text


class UnitDescriptionOut(BaseModel):
    unit_id: int
    description: str | None
    impact: Impact
    impact_reason: str
    provider: str
    provider_label: str
    model: str | None
    effort: str | None = None
    created_at: datetime
    outdated: bool
    lookups: list["AiReviewLookupOut"]


class RateImpactOut(BaseModel):
    rated: int
    failed: int
    cancelled: bool
    error: str | None


class CommentCheckOut(BaseModel):
    comment_id: str
    thread_id: str
    verdict: CommentVerdict
    reason: str


class CommentChecksOut(BaseModel):
    revision_id: int
    checks: list[CommentCheckOut]
    failed: int
    cancelled: bool
    error: str | None


class CancelOut(BaseModel):
    cancelled: bool


class AiReviewOut(BaseModel):
    reviewed: int
    findings: int
    failed: int
    cancelled: bool
    error: str | None


class AiReviewStatusOut(BaseModel):
    running: bool
    phase: AiReviewPhase | None = None
    done: int = 0
    total: int = 0
    lookups: int = 0
    part: int = 0
    parts: int = 0
    units: int
    reviewed_units: int
    runs: int = 0


class AiReviewRunOut(BaseModel):
    id: int
    status: RunStatus
    again: bool
    provider: str
    provider_label: str
    model: str | None
    effort: str | None = None
    reviewed: int
    findings: int
    failed: int
    error: str | None
    started_at: datetime
    finished_at: datetime | None


class AiReviewLookupOut(BaseModel):
    tool: str
    arguments: dict[str, Any]
    result: str
    error: bool


class AiReviewFindingOut(BaseModel):
    thread_id: str
    place: str
    body: str


class AiReviewUnitOut(BaseModel):
    label: str
    impact: Impact | None


class AiReviewPartOut(BaseModel):
    units: list[AiReviewUnitOut]
    summary: str | None = None
    findings: list[AiReviewFindingOut] = []
    lookups: list[AiReviewLookupOut] = []
    error: str | None = None


class AiReviewRatingOut(BaseModel):
    rated: int
    failed: list[str]
    error: str | None


class AiReviewRuleOut(BaseModel):
    path: str
    clipped: bool
    skipped: Literal["room", "ignored"] | None = None


class AiReviewLinkOut(BaseModel):
    path: str
    side: Side
    line: int
    unit_id: int | None


class AiReviewRunDetailOut(AiReviewRunOut):
    rating: AiReviewRatingOut | None
    parts: list[AiReviewPartOut]
    links: list[AiReviewLinkOut]
    rules: list[AiReviewRuleOut]
    rules_error: str | None = None


class AiChatSnippetOut(BaseModel):
    unit: str
    path: str
    side: Literal["after", "before"]
    first_line: int | None
    last_line: int | None
    code: str


class AiChatChangeOut(BaseModel):
    thread_id: str | None
    place: str
    change: Literal["resolved", "reopened", "edited"]
    error: str | None


class AiChatMessageOut(BaseModel):
    id: int
    role: Literal["user", "assistant"]
    body: str
    snippets: list[AiChatSnippetOut]
    lookups: list[AiReviewLookupOut]
    comments: list[AiReviewFindingOut]
    changes: list[AiChatChangeOut]
    links: list[AiReviewLinkOut]
    provider_label: str | None
    model: str | None
    effort: str | None = None
    created_at: datetime
