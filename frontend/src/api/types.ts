export type UnitState = 'approved' | 'approved_moved' | 'changed' | 'partial' | 'removed' | 'new'
export type UnitFilter = 'all' | 'todo' | 'since_last' | 'changed'
export type DiffMode = 'base' | 'approved' | 'reviewed'
export type LineChange = 'context' | 'added' | 'removed'
export type ChangeType = 'added' | 'modified' | 'removed'
export type LineRange = [number, number]

export interface Reviewer {
  id: number
  email: string
  name: string
  ai: boolean
}

export type UpdateJobState = 'idle' | 'running' | 'succeeded' | 'failed'

export interface UpdateJob {
  state: UpdateJobState
  output: string
  installed_version: string | null
  error: string | null
  started_at: string | null
  finished_at: string | null
}

export interface UpdateStatus {
  enabled: boolean
  current_version: string | null
  latest_version: string | null
  update_available: boolean
  release_url: string | null
  update_command: string | null
  checked_at: string | null
  install_method: string
  can_install: boolean
  install_note: string | null
  can_restart: boolean
  job: UpdateJob
}

export interface ReleaseNotes {
  version: string
  notes: string
  url: string
}

export interface Repo {
  id: number
  path: string
  name: string
  missing: boolean
}

export interface Refs {
  local: string[]
  remote: string[]
  default_base: string | null
}

export interface Revision {
  id: number
  number: number
  head_sha: string
  base_sha: string
  merge_base_sha: string
  created_at: string
}

export interface Review {
  id: number
  repo_id: number
  repo_name: string
  head_ref: string
  base_ref: string
  latest_revision: Revision | null
  counts: Record<UnitState, number>
  total: number
  approved: number
  open_threads: number
  total_threads: number
  last_session_at: string | null
  pull_request: ReviewPullRequest | null
  pull_request_review: boolean
}

export interface ReviewDetail extends Review {
  unsent_comments: number
  comments_to_check: string[]
}

export type ApprovalAction = 'approve' | 'approve_under_name' | 'confirm_removal' | 'revoke' | 'revoke_lines' | 'none'

export interface Unit {
  id: number
  revision_id: number
  path: string
  old_path: string | null
  module: string | null
  kind: string
  qualified_name: string
  state: UnitState
  change_type: ChangeType
  base_changed: boolean
  approval_id: string | null
  row_approvable: boolean
  rows_total: number
  rows_approved: number
  binary: boolean
  image: boolean
  todo: boolean
  action: ApprovalAction
  open_threads: number
  head_start: number | null
  head_end: number | null
}

export interface DiffRow {
  change: LineChange
  old_index: number | null
  new_index: number | null
  old_line: number | null
  new_line: number | null
  text: string
  row_hash: string | null
  approved: boolean
  selection_id: string | null
  placeholder: boolean
}

export interface UnitDiff {
  unit_id: number
  mode: DiffMode
  available_modes: DiffMode[]
  approved_text_unavailable: boolean
  binary: boolean
  unified: string
  rows: DiffRow[]
}

export interface RefreshResult {
  revision: Revision
  created: boolean
  warning: string | null
}

export interface ApprovalRequest {
  unit_id?: number
  path?: string
  head_range?: LineRange | null
  base_range?: LineRange | null
}

export interface BulkApprovalRequest {
  revision_id?: number
  unit_ids?: number[]
  paths?: string[]
}

export interface BulkApprovalResult {
  approved_unit_ids: number[]
  skipped_unit_ids: number[]
}

export interface BulkRevocationResult {
  revoked_unit_ids: number[]
  skipped_unit_ids: number[]
}

export type ThreadScope = 'review' | 'file' | 'unit'
export type ThreadStatus = 'open' | 'resolved'
export type Side = 'head' | 'base'

export interface Comment {
  id: string
  thread_id: string
  author: Reviewer
  body: string
  created_at: string
  edited_at: string | null
  deleted: boolean
  mine: boolean
  remote_url: string | null
}

export interface ThreadAnchor {
  revision_id: number
  line_offset: number | null
  outdated: boolean
  unit_id: number | null
  file_line: number | null
  end_file_line: number | null
}

export interface Thread {
  id: string
  scope: ThreadScope
  path: string | null
  module: string | null
  kind: string | null
  qualified_name: string | null
  side: Side | null
  status: ThreadStatus
  resolvable: boolean
  created_by: Reviewer
  created_at: string
  line_text: string | null
  line_count: number
  context_before: string[]
  context_after: string[]
  outdated: boolean
  anchor: ThreadAnchor | null
  comments: Comment[]
  can_delete: boolean
}

export interface NewThreadRequest {
  scope: ThreadScope
  body: string
  unit_id?: number
  path?: string
  side?: Side
  line_offset?: number
  line_count?: number
}

export interface PullRequest {
  number: number
  title: string
  url: string
  head_sha: string
  head_ref: string
  base_ref: string
  author: string
  state: string
  is_draft: boolean
  comment_count: number
  unresolved_threads: number
  body: string
}

export interface PullRequestRow {
  pull: PullRequest
  review_id: number | null
}

export interface PullRequestList {
  status: { available: boolean; authenticated: boolean; message: string }
  repository: string | null
  pulls: PullRequestRow[]
}

export interface PullSyncResult {
  updated: number
  closed: number
  failed: string[]
}

export type PullApproval = 'approved' | 'changes_requested'

export interface ReviewPullRequest {
  number: number
  title: string | null
  url: string | null
  author: string | null
  state: string | null
  description: string | null
  approval: PullApproval | null
}

export interface StackedPull {
  number: number
  title: string
  url: string
  position: number
  review_id: number | null
}

export interface PullStack {
  number: number
  repository: string
  pulls: StackedPull[]
}

export interface ForgeOverview {
  status: { available: boolean; authenticated: boolean; message: string }
  repository: string | null
  link: { provider: string; repository: string; pr_number: number } | null
  pull_request: PullRequest | null
  candidates: PullRequest[]
  head_matches: boolean | null
  error: string | null
  viewer: string | null
  viewer_reviewed_at: string | null
}

export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'

export interface ReviewSubmitResult {
  event: ReviewEvent
  published: PublishResult
  unsent_comments: number
}

export type MergeMethod = 'merge' | 'squash' | 'rebase'

export interface CommitText {
  title: string
  message: string
}

export interface MergeOptions {
  head_sha: string
  methods: MergeMethod[]
  default_method: MergeMethod | null
  commit_texts: Partial<Record<MergeMethod, CommitText>>
  blockers: string[]
  branch_deletion: 'optional' | 'automatic' | 'unavailable'
  stacked: boolean
}

export interface MergeRequest extends CommitText {
  method: MergeMethod
  head_sha: string
  delete_branch: boolean
}

export interface MergeResult {
  state: string
  branch_deleted: boolean
  branch_error: string | null
  enqueued: boolean
}

export interface PublishOutcome {
  comment_ids: string[]
  status: 'published' | 'updated' | 'skipped' | 'failed'
  detail: string
  url: string | null
}

export interface SyncResult {
  refresh: RefreshResult
  published: PublishResult | null
  publish_error: string | null
  unsent_comments: number
  marked_viewed: string[]
  not_viewed: Record<string, string>
  viewed_error: string | null
}

export interface ConversationSync {
  changes: number
  new_commits: boolean
  state: string
}

export interface PublishResult {
  review_url: string | null
  outcomes: PublishOutcome[]
  stopped: string | null
}

export interface DirectoryEntry {
  name: string
  path: string
  is_repo: boolean
}

export interface DirectoryListing {
  path: string
  parent: string | null
  home: string
  is_repo: boolean
  entries: DirectoryEntry[]
  truncated: boolean
}

export interface EditorTheme {
  id: string
  label: string
  editor: string
  extension: string
  type: 'light' | 'dark'
}

export interface FoundRepository {
  name: string
  path: string
  registered: boolean
}

export interface RepositoryScan {
  root: string
  repositories: FoundRepository[]
  truncated: boolean
}

export interface AiStatus {
  configured: boolean
  provider: AiProviderName | null
  label: string | null
  model: string | null
  endpoint: string | null
  api_key_env: string | null
  api_key_set: boolean
  problem: string | null
  config_file: string | null
  target: string | null
  operations: AiOperation[]
}

export type AiOperationKey = 'describe' | 'impact' | 'review' | 'chat'

export type AiEffort = 'low' | 'medium' | 'high'

export type AiProviderName = 'claude-code' | 'anthropic' | 'openai-compatible'

export interface AiOperationChoice {
  provider: AiProviderName | null
  model: string | null
  effort: AiEffort | null
  endpoint: string | null
  api_key_env: string | null
}

export interface AiRoute {
  label: string | null
  model: string | null
  endpoint: string | null
}

export interface AiOperation extends AiOperationChoice {
  key: AiOperationKey
  title: string
  uses: AiRoute | null
  problem: string | null
}

export interface AiModel {
  id: string
  effort: boolean | null
  name?: string | null
}

export interface AiModels {
  models: AiModel[]
  problem: string | null
}

export interface AiConfigFields {
  provider: string | null
  model: string | null
  endpoint: string | null
  api_key_env: string | null
  timeout: number | null
  max_tokens: number | null
  max_code_characters: number | null
}

export interface AiConfig extends AiConfigFields {
  config_file: string | null
  problem: string | null
}

export interface AiTestResult {
  ok: boolean
  message: string
  elapsed_ms: number
}

export type Impact = 'low' | 'medium' | 'high'

export interface UnitDescription {
  unit_id: number
  description: string | null
  impact: Impact
  impact_reason: string
  provider: string
  provider_label: string
  model: string | null
  effort: string | null
  created_at: string
  outdated: boolean
  lookups: AiReviewLookup[]
}

export type DescribedUnit = UnitDescription & { description: string }

export interface RateImpactResult {
  rated: number
  failed: number
  cancelled: boolean
  error: string | null
}

export type CommentVerdict = 'relevant' | 'addressed' | 'unclear'

export interface CommentCheck {
  comment_id: string
  thread_id: string
  verdict: CommentVerdict
  reason: string
}

export interface CommentChecksResult {
  revision_id: number
  checks: CommentCheck[]
  failed: number
  cancelled: boolean
  error: string | null
}

export interface AiReviewResult {
  reviewed: number
  findings: number
  failed: number
  cancelled: boolean
  error: string | null
}

export type AiReviewPhase = 'reviewing'

export interface AiReviewStatus {
  running: boolean
  phase: AiReviewPhase | null
  done: number
  total: number
  lookups: number
  part: number
  parts: number
  units: number
  reviewed_units: number
  runs: number
}

export type AiReviewRunStatus = 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted'

export interface AiReviewRun {
  id: number
  status: AiReviewRunStatus
  again: boolean
  provider: string
  provider_label: string
  model: string | null
  effort: string | null
  reviewed: number
  findings: number
  failed: number
  error: string | null
  started_at: string
  finished_at: string | null
}

export interface AiReviewLookup {
  tool: string
  arguments: Record<string, unknown>
  result: string
  error: boolean
}

export interface AiReviewFinding {
  thread_id: string
  place: string
  body: string
}

export interface AiReviewPart {
  units: { label: string; impact: Impact | null }[]
  summary: string | null
  findings: AiReviewFinding[]
  lookups: AiReviewLookup[]
  error: string | null
}

export interface AiReviewLink {
  path: string
  side: Side
  line: number
  unit_id: number | null
}

export interface AiReviewRunDetail extends AiReviewRun {
  rating: { rated: number; failed: string[]; error: string | null } | null
  parts: AiReviewPart[]
  links: AiReviewLink[]
  rules: AiReviewRule[]
  rules_error: string | null
}

export interface AiReviewRule {
  path: string
  clipped: boolean
  skipped: 'room' | 'ignored' | null
}

export interface AiChatSnippet {
  unit: string
  path: string
  side: 'after' | 'before'
  first_line: number | null
  last_line: number | null
  code: string
}

export interface AiChatChange {
  thread_id: string | null
  place: string
  change: 'resolved' | 'reopened' | 'edited'
  error: string | null
}

export interface AiChatMessage {
  id: number
  role: 'user' | 'assistant'
  body: string
  snippets: AiChatSnippet[]
  lookups: AiReviewLookup[]
  comments: AiReviewFinding[]
  changes: AiChatChange[]
  links: AiReviewLink[]
  provider_label: string | null
  model: string | null
  effort: string | null
  created_at: string
}

export interface AiPrompt {
  key: AiOperationKey
  default: string
  custom: string | null
}

export interface AiPrompts {
  prompts: AiPrompt[]
  problem: string | null
}

export interface CodeRangeRequest {
  unit_id: number
  side: Side
  line_offset: number
  line_count: number
}

export interface CodeRange extends CodeRangeRequest {
  path: string
  qualified_name: string
  kind: string
  first_line: number | null
  last_line: number | null
}

export interface Move {
  removed: CodeRange
  added: CodeRange
  similarity: number
  identical: boolean
}

export type ComparisonRequest = { left: CodeRangeRequest; right: CodeRangeRequest } | { pasted: string; right: CodeRangeRequest }

export interface Comparison {
  left: CodeRange | null
  right: CodeRange
  identical: boolean
  unified: string
  rows: DiffRow[]
}
