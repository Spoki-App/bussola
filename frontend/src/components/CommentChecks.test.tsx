import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { mergeChecks } from '../api/commentChecks'
import type { AiStatus, Comment, CommentCheck, CommentChecksResult, ReviewDetail, Thread } from '../api/types'
import { useCommentChecks } from '../hooks/useCommentChecks'
import { CommentChecksContext } from '../review/commentChecks'
import { rememberAiConsent } from '../settings/aiConsent'
import { CommentChecks } from './CommentChecks'
import { ThreadView } from './ThreadView'

const AI: AiStatus = {
  configured: true,
  provider: 'anthropic',
  label: 'Anthropic API',
  model: 'claude-opus-5-5',
  endpoint: 'https://api.anthropic.com',
  api_key_env: 'ANTHROPIC_API_KEY',
  api_key_set: true,
  problem: null,
  config_file: null,
  target: '["anthropic", "claude-opus-5-5", "https://api.anthropic.com"]',
  operations: [],
}

const author = { id: 1, email: 'a@b.c', name: 'Alice', ai: false }

const comment: Comment = {
  id: 'c1',
  thread_id: 't1',
  author,
  body: 'What if items is empty?\nPlease check.',
  created_at: '2026-10-28T10:00:00Z',
  edited_at: null,
  deleted: false,
  mine: true,
  remote_url: null,
}

const thread: Thread = {
  id: 't1',
  scope: 'review',
  path: null,
  module: null,
  kind: null,
  qualified_name: null,
  side: null,
  status: 'open',
  resolvable: false,
  created_by: author,
  created_at: '2026-10-28T10:00:00Z',
  line_text: null,
  line_count: 1,
  context_before: [],
  context_after: [],
  outdated: false,
  anchor: null,
  comments: [comment],
  can_delete: true,
}

function reviewWith(toCheck: string[], revisionId = 5): ReviewDetail {
  return {
    id: 1,
    repo_id: 3,
    repo_name: 'widgets',
    head_ref: 'refs/bussola/pull/7',
    base_ref: 'origin/main',
    latest_revision: { id: revisionId, number: 2, head_sha: 'abc', base_sha: 'def', merge_base_sha: 'def', created_at: '2026-10-28T11:00:00Z' },
    counts: { approved: 0, approved_moved: 0, changed: 0, partial: 0, removed: 0, new: 0 },
    total: 0,
    approved: 0,
    open_threads: 0,
    total_threads: 1,
    last_session_at: null,
    pull_request: { number: 7, title: 'Sum', url: null, author: null, state: 'OPEN', description: null, approval: null },
    pull_request_review: true,
    unsent_comments: toCheck.length,
    comments_to_check: toCheck,
  }
}

const check: CommentCheck = { comment_id: 'c1', thread_id: 't1', verdict: 'addressed', reason: '`total` now accepts no items.' }
const answer: CommentChecksResult = { revision_id: 5, checks: [check], failed: 0, cancelled: false, error: null }

function Page({ review }: { review: ReviewDetail }) {
  const state = useCommentChecks(review.id, review)
  return (
    <CommentChecksContext value={state.checks}>
      <CommentChecks review={review} state={state} />
      <ThreadView reviewId={review.id} thread={thread} />
    </CommentChecksContext>
  )
}

function renderPage(review: ReviewDetail, result = answer) {
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/repos/3/ai') {
      return Promise.resolve(Response.json(AI))
    }
    return Promise.resolve(Response.json(url === '/api/reviews/1/comments/check' ? result : [thread]))
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const page = (shown: ReviewDetail) => (
    <QueryClientProvider client={client}>
      <Page review={shown} />
    </QueryClientProvider>
  )
  const view = render(page(review))
  return { show: (shown: ReviewDetail) => { view.rerender(page(shown)) } }
}

describe('checking comments not sent yet', () => {
  beforeEach(() => {
    window.localStorage.clear()
    if (AI.target) {
      rememberAiConsent(AI.target)
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows nothing when no comment was written before the latest commits', () => {
    renderPage(reviewWith([]))

    expect(screen.queryByText(/not sent yet/)).not.toBeInTheDocument()
  })

  it('shows the answer in the header and next to the comment', async () => {
    renderPage(reviewWith(['c1']))

    expect(screen.getByText('1 comment not sent yet was written before the latest commits.')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Check with AI' }))

    expect(await screen.findAllByText('Addressed')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'What if items is empty?' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /with AI/ })).not.toBeInTheDocument()
  })

  it('drops the answer once the comment is edited or the code moves on', async () => {
    const view = renderPage(reviewWith(['c1']))
    fireEvent.click(await screen.findByRole('button', { name: 'Check with AI' }))
    await screen.findAllByText('Addressed')

    view.show(reviewWith([]))
    expect(screen.queryByText('Addressed')).not.toBeInTheDocument()

    view.show(reviewWith(['c1'], 6))
    expect(screen.queryByText('Addressed')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check with AI' })).toBeInTheDocument()
  })

  it('says why a comment was not checked', async () => {
    renderPage(reviewWith(['c1']), { ...answer, checks: [], failed: 1, error: 'The provider is busy' })
    fireEvent.click(await screen.findByRole('button', { name: 'Check with AI' }))

    await waitFor(() => {
      expect(screen.getByText('1 comment not checked: The provider is busy')).toBeInTheDocument()
    })
  })

  it('keeps the earlier answers of the same revision', () => {
    const other: CommentCheck = { ...check, comment_id: 'c2', verdict: 'relevant' }

    expect(mergeChecks(answer, { ...answer, checks: [other] }).checks).toEqual([check, other])
    expect(mergeChecks(answer, { ...answer, revision_id: 6, checks: [other] }).checks).toEqual([other])
  })
})
