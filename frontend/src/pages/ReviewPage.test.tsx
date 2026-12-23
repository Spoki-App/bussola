import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SourceFile } from '../api/navigation'
import type { AiChatMessage, MergeOptions, PublishOutcome, ReviewDetail, ReviewSubmitResult, SyncResult, Unit, UnitDiff } from '../api/types'
import type { PendingLink } from '../review/linkFocus'
import { setDiffLayout } from '../hooks/useDiffLayout'
import { AUTO_RECEIVE_RETRY_MS, announceReceived, autoReceiveGate, claimLease, leaseKey } from '../review/autoReceive'
import { holdAutoSync } from '../review/autoSyncHold'
import { setAutoSync } from '../settings/autoSync'
import { DEFAULT_DIFF_LAYOUT } from '../settings/diffLayout'
import { bringNear, installIntersectionObserver } from '../test/intersectionObserver'
import { ReviewPage, type ReviewExtensions } from './ReviewPage'

const revision = { id: 2, number: 1, head_sha: 'b', base_sha: 'a', merge_base_sha: 'a', created_at: '2026-11-04T10:00:00Z' }

function reviewWithTitle(title: string): ReviewDetail {
  return {
    id: 3,
    repo_id: 1,
    repo_name: 'bussola',
    head_ref: 'refs/bussola/pull/34',
    base_ref: 'origin/main',
    latest_revision: revision,
    counts: { approved: 0, approved_moved: 0, changed: 0, partial: 0, removed: 0, new: 0 },
    total: 0,
    approved: 0,
    open_threads: 0,
    total_threads: 0,
    last_session_at: null,
    pull_request: { number: 34, title, url: null, author: null, state: 'OPEN', description: null, approval: null },
    pull_request_review: true,
    unsent_comments: 0,
    comments_to_check: [],
  }
}

function renderPage(extensions?: ReviewExtensions) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ReviewPage reviewId={3} extensions={extensions} />
    </QueryClientProvider>,
  )
}

const synced: SyncResult = {
  refresh: { revision, created: false, warning: null },
  published: null,
  publish_error: null,
  unsent_comments: 0,
  marked_viewed: [],
  not_viewed: {},
  viewed_error: null,
}

function stubServer() {
  let title = 'feat: first title'
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url === '/api/reviews/3/sync') {
        title = 'feat: renamed on GitHub'
        return Promise.resolve(Response.json(synced))
      }
      if (url === '/api/reviews/3/forge/sync') {
        return Promise.resolve(Response.json({ changes: 0, new_commits: false, state: 'OPEN' }))
      }
      return Promise.resolve(Response.json(url === '/api/reviews/3' ? reviewWithTitle(title) : []))
    }),
  )
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false
    this.dispatchEvent(new Event('close'))
  }
})

describe('ReviewPage window title', () => {
  beforeEach(() => {
    document.title = 'bussola'
    stubServer()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('names the pull request, follows its title after a sync and goes back to the default when left', async () => {
    const { unmount } = renderPage()

    await waitFor(() => {
      expect(document.title).toBe('bussola#34 feat: first title')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Sync' }))

    await waitFor(() => {
      expect(document.title).toBe('bussola#34 feat: renamed on GitHub')
    })

    unmount()

    expect(document.title).toBe('bussola')
  })
})

describe('ReviewPage new commits with comments not sent yet', () => {
  afterEach(() => {
    act(() => { setAutoSync(true) })
    window.localStorage.clear()
    vi.unstubAllGlobals()
  })

  it('gets the new commits without sending the comments, also with auto-sync off', async () => {
    setAutoSync(false)
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/reviews/3/refresh') {
        return Promise.resolve(Response.json({ revision: { ...revision, number: 2 }, created: true, warning: null }))
      }
      if (url === '/api/reviews/3/forge/sync') {
        return Promise.resolve(Response.json({ changes: 0, new_commits: true, state: 'OPEN' }))
      }
      return Promise.resolve(Response.json(url === '/api/reviews/3' ? { ...reviewWithTitle('feat: title'), unsent_comments: 2 } : []))
    })
    vi.stubGlobal('fetch', fetchMock)
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Get new commits without sending' }))

    expect(await screen.findByText('New commits found: revision 2 recorded. Your comments were not sent.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/reviews/3/refresh', expect.objectContaining({ method: 'POST', body: JSON.stringify({ fetch: true }) }))
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/reviews/3/sync')
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/reviews/3/forge/sync')
  })
})

interface AutoServer {
  state?: string
  unsent?: number
  refresh?: () => Promise<Response>
  sync?: () => Promise<Response>
}

function stubAutoServer({ state = 'OPEN', unsent = 2, refresh, sync }: AutoServer = {}) {
  let received = false
  const calls: string[] = []
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    if (url === '/api/reviews/3/refresh') {
      if (refresh) {
        return refresh()
      }
      received = true
      return Promise.resolve(Response.json({ revision: { ...revision, id: 5, number: 2, head_sha: 'c' }, created: true, warning: null }))
    }
    if (url === '/api/reviews/3/sync') {
      received = true
      return sync ? sync() : Promise.resolve(Response.json(synced))
    }
    if (url === '/api/reviews/3/forge/sync') {
      return Promise.resolve(Response.json({ changes: 0, new_commits: !received, state }))
    }
    if (url === '/api/reviews/3/forge/merge') {
      return Promise.resolve(Response.json(mergeOptions))
    }
    if (url === '/api/reviews/3') {
      const detail = reviewWithTitle('feat: title')
      const pull = detail.pull_request && { ...detail.pull_request, state }
      return Promise.resolve(Response.json({ ...detail, pull_request: pull, unsent_comments: unsent, latest_revision: received ? { ...revision, id: 5, number: 2, head_sha: 'c' } : revision }))
    }
    return Promise.resolve(Response.json([]))
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    calls,
    count: (call: string) => calls.filter((made) => made === call).length,
    receivedElsewhere: () => { received = true },
  }
}

const mergeOptions: MergeOptions = {
  head_sha: 'b',
  methods: ['squash'],
  default_method: 'squash',
  commit_texts: { squash: { title: 'feat: title (#34)', message: '' } },
  blockers: [],
  branch_deletion: 'optional',
  stacked: false,
}

const GITHUB_CALLS = ['POST /api/reviews/3/forge/sync', 'POST /api/reviews/3/refresh', 'POST /api/reviews/3/sync']

function flush() {
  return act(() => new Promise((resolve) => setTimeout(resolve, 30)))
}

const REFRESH = 'POST /api/reviews/3/refresh'

describe('ReviewPage auto-sync', () => {
  let hidden = false

  beforeEach(() => {
    hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    window.localStorage.clear()
    autoReceiveGate.reset()
  })

  afterEach(() => {
    act(() => { setAutoSync(true) })
    window.localStorage.clear()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(document, 'hidden')
  })

  it('brings in new commits by itself, without sending comments or marking files as viewed', async () => {
    const server = stubAutoServer()
    const fetchMock = vi.mocked(fetch)
    renderPage()

    expect(await screen.findByText('Auto-sync brought in the new commits. New commits found: revision 2 recorded. 2 comments not sent yet: press Sync to send them.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/reviews/3/refresh', expect.objectContaining({ method: 'POST', body: JSON.stringify({ fetch: true }) }))
    await waitFor(() => { expect(screen.getByText('Revision 2')).toBeInTheDocument() })
    await flush()
    expect(server.count(REFRESH)).toBe(1)
    expect(server.calls).not.toContain('POST /api/reviews/3/sync')
    expect(screen.queryByText(/New commits were pushed/)).not.toBeInTheDocument()
    expect(window.localStorage.getItem(leaseKey(3))).toContain('"done":true')
  })

  it('leaves GitHub alone while it is off, and Sync still works', async () => {
    setAutoSync(false)
    const server = stubAutoServer()
    renderPage()

    expect(await screen.findByText(/New commits and comments come in only when you press Sync/)).toBeInTheDocument()
    await flush()
    expect(server.calls.filter((call) => GITHUB_CALLS.includes(call))).toEqual([])

    fireEvent.keyDown(window, { key: 'r' })

    await waitFor(() => { expect(server.count('POST /api/reviews/3/sync')).toBe(1) })
    expect(server.count(REFRESH)).toBe(0)
  })

  it('is turned off and on for this pull request from the header, whatever the setting says', async () => {
    setAutoSync(false)
    const server = stubAutoServer()
    renderPage()

    const autoSync = await screen.findByRole('switch', { name: 'Auto-sync this pull request' })
    expect(autoSync).not.toBeChecked()
    expect(autoSync).toHaveTextContent('Auto-sync off')
    fireEvent.click(autoSync)
    expect(autoSync).toBeChecked()
    expect(autoSync).toHaveTextContent('Auto-sync on')
    expect(window.localStorage.getItem('bussola.autoSync')).toBe('false')

    await waitFor(() => { expect(server.count(REFRESH)).toBe(1) })
    expect(await screen.findByText(/^Auto-sync brought in the new commits/)).toBeInTheDocument()
  })

  it('brings in new commits while the window is hidden', async () => {
    hidden = true
    const server = stubAutoServer()
    renderPage()

    expect(await screen.findByText(/Auto-sync brought in the new commits/)).toBeInTheDocument()
    await flush()
    expect(server.count(REFRESH)).toBe(1)
    expect(server.calls).not.toContain('POST /api/reviews/3/sync')
  })

  it('waits for the comment being written or the dialog open, then brings the commits in', async () => {
    const release = holdAutoSync()
    const server = stubAutoServer({ unsent: 0 })
    renderPage()

    expect(await screen.findByText('New commits were pushed to this pull request. Auto-sync brings them in once you finish the comment you are writing and close any open dialog.')).toBeInTheDocument()
    await flush()
    expect(server.count(REFRESH)).toBe(0)
    expect(claimLease(3, 'other', 'another window', Date.now())).toBe(false)

    act(release)

    await waitFor(() => { expect(server.count(REFRESH)).toBe(1) })
    expect(await screen.findByText('Auto-sync brought in the new commits. New commits found: revision 2 recorded.')).toBeInTheDocument()
  })

  it('waits while the Merge dialog is open', async () => {
    const server = stubAutoServer()
    const release = holdAutoSync()
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Merge' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    act(release)
    await flush()

    expect(server.count(REFRESH)).toBe(0)

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => { expect(server.count(REFRESH)).toBe(1) })
  })

  it.each(['MERGED', 'CLOSED'])('stops once the pull request is %s', async (state) => {
    const server = stubAutoServer({ state })
    renderPage()

    await waitFor(() => { expect(server.count('POST /api/reviews/3/forge/sync')).toBe(1) })
    await flush()

    expect(server.count(REFRESH)).toBe(0)
  })

  it('never runs next to a manual Sync', async () => {
    let finishSync: (response: Response) => void = () => undefined
    const server = stubAutoServer({ sync: () => new Promise((resolve) => { finishSync = resolve }) })
    const release = holdAutoSync()
    renderPage()
    await screen.findByText(/New commits were pushed to this pull request/)

    fireEvent.click(screen.getByRole('button', { name: /^Sync/ }))
    await waitFor(() => { expect(server.count('POST /api/reviews/3/sync')).toBe(1) })
    act(release)
    await flush()

    expect(server.count(REFRESH)).toBe(0)

    await act(async () => {
      finishSync(Response.json({ ...synced, refresh: { revision: { ...revision, id: 5, number: 2, head_sha: 'c' }, created: true, warning: null } }))
      await Promise.resolve()
    })
    await waitFor(() => { expect(screen.getByText('Revision 2')).toBeInTheDocument() })
    await flush()

    expect(server.count(REFRESH)).toBe(0)
  })

  it('backs off after a failure instead of trying again at once', async () => {
    const server = stubAutoServer({ refresh: () => Promise.resolve(Response.json({ detail: 'gh: rate limit exceeded' }, { status: 502 })) })
    renderPage()

    expect(await screen.findByText(/Auto-sync could not bring them in \(gh: rate limit exceeded\) and tries again later/)).toBeInTheDocument()
    await flush()

    expect(server.count(REFRESH)).toBe(1)
    expect(autoReceiveGate.waitMs(3, 'b', Date.now())).toBeGreaterThan(AUTO_RECEIVE_RETRY_MS - 5000)
    expect(screen.getByRole('button', { name: 'Get new commits without sending' })).toBeEnabled()
    expect(screen.queryByText(/^Request failed/)).not.toBeInTheDocument()
  })

  it('treats a refresh that found nothing new as a failure to retry later', async () => {
    const server = stubAutoServer({ refresh: () => Promise.resolve(Response.json({ revision, created: false, warning: 'Could not fetch (offline). Checked the local branch instead.' })) })
    renderPage()

    expect(await screen.findByText(/Auto-sync could not bring them in \(Could not fetch \(offline\)\. Checked the local branch instead\.\)/)).toBeInTheDocument()
    await flush()

    expect(server.count(REFRESH)).toBe(1)
  })

  it('leaves the commits to another window that is bringing them in, and follows it when it is done', async () => {
    window.localStorage.setItem(leaseKey(3), JSON.stringify({ owner: 'other-window', headSha: 'b', until: Date.now() + 60_000, done: false }))
    const server = stubAutoServer()
    renderPage()

    expect(await screen.findByText(/New commits were pushed to this pull request/)).toBeInTheDocument()
    await flush()
    expect(server.count(REFRESH)).toBe(0)

    const reads = server.count('GET /api/reviews/3')
    server.receivedElsewhere()
    announceReceived({ reviewId: 3, source: 'other-window' })

    expect(await screen.findByText('Revision 2')).toBeInTheDocument()
    expect(server.count('GET /api/reviews/3')).toBeGreaterThan(reads)
    await flush()
    expect(server.count(REFRESH)).toBe(0)
    expect(screen.queryByText(/New commits were pushed/)).not.toBeInTheDocument()
  })
})

describe('ReviewPage conversation panel', () => {
  const extensions: ReviewExtensions = { sidePanel: { label: 'conversation', count: 2, content: <><p>Thread list</p><textarea aria-label="Review comment" /></> } }

  beforeEach(() => {
    window.localStorage.clear()
    stubServer()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('hides the panel behind a thin bar with the open count and remembers it after a reload', async () => {
    window.localStorage.setItem('bussola.sidePanelHidden', 'false')
    const { unmount } = renderPage(extensions)

    expect(await screen.findByText('Thread list')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Hide conversation' }))

    expect(screen.getByText('Thread list')).not.toBeVisible()
    const reopen = screen.getByRole('button', { name: 'Show conversation (2 open)' })
    expect(reopen).toHaveAttribute('aria-expanded', 'false')
    expect(reopen).toHaveTextContent('2')
    expect(window.localStorage.getItem('bussola.sidePanelHidden')).toBe('true')

    unmount()
    renderPage(extensions)

    expect(await screen.findByRole('button', { name: 'Show conversation (2 open)' })).toBeInTheDocument()
    expect(screen.getByText('Thread list')).not.toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Show conversation (2 open)' }))

    expect(screen.getByText('Thread list')).toBeVisible()
    expect(window.localStorage.getItem('bussola.sidePanelHidden')).toBe('false')
  })

  it('draws the conversation toggle as a right column and the files toggle as a left one', async () => {
    window.localStorage.setItem('bussola.sidePanelHidden', 'true')
    renderPage(extensions)
    const divider = (button: HTMLElement) => button.querySelector('path')?.getAttribute('d')

    expect(divider(await screen.findByRole('button', { name: 'Show conversation (2 open)' }))).toBe('M10 2.5v11')
    expect(divider(screen.getByRole('button', { name: 'Files' }))).toBe('M6 2.5v11')
  })

  it('keeps an unsent comment while the panel is hidden', async () => {
    window.localStorage.setItem('bussola.sidePanelHidden', 'false')
    renderPage(extensions)
    fireEvent.change(await screen.findByRole('textbox', { name: 'Review comment' }), { target: { value: 'Not sent yet' } })

    fireEvent.click(screen.getByRole('button', { name: 'Hide conversation' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show conversation (2 open)' }))

    expect(screen.getByRole('textbox', { name: 'Review comment' })).toHaveValue('Not sent yet')
  })

  it('toggles the panel with t, but not while typing', async () => {
    window.localStorage.setItem('bussola.sidePanelHidden', 'true')
    renderPage(extensions)
    await screen.findByRole('button', { name: 'Show conversation (2 open)' })

    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 't' })
    expect(screen.getByText('Thread list')).not.toBeVisible()

    fireEvent.keyDown(window, { key: 't' })
    expect(screen.getByText('Thread list')).toBeVisible()
    expect(window.localStorage.getItem('bussola.sidePanelHidden')).toBe('false')

    fireEvent.keyDown(window, { key: 't' })
    expect(screen.getByText('Thread list')).not.toBeVisible()
    expect(window.localStorage.getItem('bussola.sidePanelHidden')).toBe('true')
  })

  it('opens the panel in a full-height window and closes it with Esc, the close button or the backdrop, giving focus back to the control', async () => {
    window.localStorage.setItem('bussola.sidePanelHidden', 'false')
    renderPage(extensions)
    await screen.findByRole('button', { name: 'Expand conversation' })
    const closeWays = [
      () => { fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), { key: 'Escape' }) },
      () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })) },
      () => {
        const backdrop = document.querySelector('.side-panel-backdrop')
        if (backdrop) {
          fireEvent.click(backdrop)
        }
      },
    ]

    for (const close of closeWays) {
      fireEvent.click(screen.getByRole('button', { name: 'Expand conversation' }))

      const dialog = screen.getByRole('dialog', { name: 'conversation' })
      expect(dialog).toHaveAttribute('aria-modal', 'true')
      expect(within(dialog).getByText('Thread list')).toBeVisible()
      expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus()
      expect(screen.queryByRole('button', { name: 'Hide conversation' })).not.toBeInTheDocument()

      close()

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Expand conversation' })).toHaveFocus()
      expect(screen.getByText('Thread list')).toBeVisible()
    }
  })

  it('keeps the keyboard focus inside the window while it is open, and t closes it', async () => {
    window.localStorage.setItem('bussola.sidePanelHidden', 'false')
    renderPage(extensions)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand conversation' }))
    const close = screen.getByRole('button', { name: 'Close' })
    const comment = screen.getByRole('textbox', { name: 'Review comment' })

    comment.focus()
    fireEvent.keyDown(comment, { key: 'Tab' })
    expect(close).toHaveFocus()

    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(comment).toHaveFocus()

    screen.getByRole('searchbox').focus()
    expect(close).toHaveFocus()

    fireEvent.keyDown(window, { key: 'r' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/reviews/3/sync')).toBe(false)

    fireEvent.keyDown(window, { key: 't' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('Thread list')).toBeVisible()
    expect(window.localStorage.getItem('bussola.sidePanelHidden')).toBe('false')
  })

  it('keeps what is in the panel when it moves to the window and back, and Esc in a text field leaves it open', async () => {
    window.localStorage.setItem('bussola.sidePanelHidden', 'false')
    renderPage(extensions)
    const comment = await screen.findByRole('textbox', { name: 'Review comment' })
    fireEvent.change(comment, { target: { value: 'Not sent yet' } })

    fireEvent.click(screen.getByRole('button', { name: 'Expand conversation' }))
    expect(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Review comment' })).toBe(comment)

    fireEvent.keyDown(comment, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    fireEvent.change(comment, { target: { value: 'Not sent yet, longer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(screen.getByRole('textbox', { name: 'Review comment' })).toBe(comment)
    expect(comment).toHaveValue('Not sent yet, longer')
  })

  it('closes the window when a link shows code in the review, and keeps it for a thread of the panel', async () => {
    window.localStorage.setItem('bussola.sidePanelHidden', 'false')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const page = (link?: PendingLink) => (
      <QueryClientProvider client={client}>
        <ReviewPage reviewId={3} extensions={{ ...extensions, link }} />
      </QueryClientProvider>
    )
    const { rerender } = render(page())
    fireEvent.click(await screen.findByRole('button', { name: 'Expand conversation' }))

    rerender(page({ key: 'thread', ready: true, resolve: () => ({ unitId: null, elementId: 'thread-1' }) }))
    expect(screen.getByRole('dialog', { name: 'conversation' })).toBeInTheDocument()

    rerender(page({ key: 'code', ready: true, resolve: () => ({ unitId: 7, elementId: 'unit-7' }) }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).not.toBeInTheDocument() })
    expect(screen.getByText('Thread list')).toBeVisible()
  })

  it('offers the window only while the panel is shown', async () => {
    window.localStorage.setItem('bussola.sidePanelHidden', 'true')
    renderPage(extensions)
    await screen.findByRole('button', { name: 'Show conversation (2 open)' })

    expect(screen.queryByRole('button', { name: 'Expand conversation' })).not.toBeInTheDocument()
  })
})

describe('ReviewPage merge', () => {
  let enqueue = false

  beforeEach(() => {
    enqueue = false
    let state = 'OPEN'
    const options: MergeOptions = {
      head_sha: 'b',
      methods: ['squash'],
      default_method: 'squash',
      commit_texts: { squash: { title: 'feat: first title (#34)', message: '' } },
      blockers: [],
      branch_deletion: 'optional',
      stacked: false,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url === '/api/reviews/3/forge/merge') {
          if (init?.method === 'POST') {
            state = enqueue ? state : 'MERGED'
            return Promise.resolve(Response.json({ state, branch_deleted: false, branch_error: null, enqueued: enqueue }))
          }
          return Promise.resolve(Response.json(options))
        }
        if (url === '/api/reviews/3') {
          const review = reviewWithTitle('feat: first title')
          return Promise.resolve(Response.json({ ...review, pull_request: review.pull_request && { ...review.pull_request, state } }))
        }
        return Promise.resolve(Response.json([]))
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens the merge options in a dialog and shows the result in the header after merging', async () => {
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Merge' }))
    const dialog = screen.getByRole('dialog', { name: 'Merge pull request' })
    expect(dialog).toHaveAttribute('open')
    expect(await within(dialog).findByLabelText('Commit title')).toHaveValue('feat: first title (#34)')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }))

    expect(await screen.findByText('Pull request merged.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Merge' })).not.toBeInTheDocument() })
  })

  it('says when GitHub added the pull request to the merge queue instead of merging it', async () => {
    enqueue = true
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Merge' }))
    const dialog = screen.getByRole('dialog', { name: 'Merge pull request' })
    await within(dialog).findByLabelText('Commit title')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Merge' }))

    expect(await screen.findByText(/Pull request added to the merge queue/)).toBeInTheDocument()
    expect(screen.queryByText('Pull request merged.')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Merge' })).toBeInTheDocument()
  })
})

describe('ReviewPage submit review', () => {
  const failure = (detail: string) => Promise.resolve(Response.json({ detail }, { status: 502 }))

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const STEPS = ['/api/reviews/3/forge/review', '/api/reviews/3/sync', '/api/reviews/3/sessions']

  const submittedReview: ReviewSubmitResult = { event: 'COMMENT', published: { review_url: null, outcomes: [], stopped: null }, unsent_comments: 0 }

  function stubSubmit({ submit = true, sync = true, finish = true, submitBody = submittedReview, syncBody = synced, syncGate = Promise.resolve() } = {}) {
    const posts: string[] = []
    const answers: Record<string, [boolean, unknown, string]> = {
      [STEPS[0]]: [submit, submitBody, 'GitHub refused the review'],
      [STEPS[1]]: [sync, syncBody, 'Could not reach GitHub'],
      [STEPS[2]]: [finish, {}, 'Database is locked'],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url in answers) {
          posts.push(url)
          const [ok, body, error] = answers[url]
          const answer = () => (ok ? Promise.resolve(Response.json(body)) : failure(error))
          return url === STEPS[1] ? syncGate.then(answer) : answer()
        }
        if (url === '/api/reviews/3/forge/sync') {
          return Promise.resolve(Response.json({ changes: 0, new_commits: false, state: 'OPEN' }))
        }
        return Promise.resolve(Response.json(url === '/api/reviews/3' ? reviewWithTitle('feat: first title') : []))
      }),
    )
    return posts
  }

  async function submitReview() {
    const page = renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Submit review' }))
    const dialog = screen.getByRole('dialog', { name: 'Finish your review' })
    fireEvent.change(within(dialog).getByLabelText('Review summary (Markdown)'), { target: { value: 'Looks good' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Submit review' }))
    return page
  }

  it('syncs and marks as reviewed after submitting, sending the review once', async () => {
    const posts = stubSubmit()

    await submitReview()

    expect(await screen.findByText('Synced and marked as reviewed.', { exact: false })).toBeInTheDocument()
    expect(posts).toEqual(STEPS)
  })

  it('keeps the dialog and the summary, and neither syncs nor marks as reviewed, when GitHub stops the review part way', async () => {
    const sent: PublishOutcome = { comment_ids: ['c'], status: 'published', detail: 'Review comment', url: null }
    const partial: ReviewSubmitResult = { ...submittedReview, published: { review_url: 'https://github.com/acme/widgets/pull/7#r1', outcomes: [sent, sent], stopped: 'GitHub is limiting how fast comments can be created. Try again in about 2 minutes.' }, unsent_comments: 3 }
    const posts = stubSubmit({ submitBody: partial })

    await submitReview()

    const dialog = await screen.findByRole('dialog', { name: 'Finish your review' })
    expect(await within(dialog).findByRole('status')).toHaveTextContent(
      'Sent 2 comments to GitHub. 3 comments not sent yet and kept for later: GitHub is limiting how fast comments can be created. Try again in about 2 minutes. Submit the review again to send them and finish the review.',
    )
    expect(within(dialog).getByLabelText('Review summary (Markdown)')).toHaveValue('Looks good')
    expect(posts).toEqual(STEPS.slice(0, 1))
  })

  it('does not mark as reviewed when the sync fails', async () => {
    const posts = stubSubmit({ sync: false })

    await submitReview()

    expect(await screen.findByText('Sync failed, so it was not marked as reviewed', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('Could not reach GitHub')).toBeInTheDocument()
    expect(posts).toEqual(STEPS.slice(0, 2))
  })

  it('does not mark as reviewed when the sync could only check the local branch', async () => {
    const posts = stubSubmit({ syncBody: { ...synced, refresh: { ...synced.refresh, warning: 'Could not fetch (offline). Checked the local branch instead.' } } })

    await submitReview()

    expect(await screen.findByText('Sync failed, so it was not marked as reviewed', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('Could not fetch (offline)', { exact: false })).toBeInTheDocument()
    expect(posts).toEqual(STEPS.slice(0, 2))
  })

  it('still marks as reviewed when the page is left during the sync', async () => {
    let openGate: () => void = () => undefined
    const posts = stubSubmit({ syncGate: new Promise<void>((done) => { openGate = done }) })

    const { unmount } = await submitReview()
    await waitFor(() => { expect(posts).toEqual(STEPS.slice(0, 2)) })
    unmount()
    openGate()

    await waitFor(() => { expect(posts).toEqual(STEPS) })
  })

  it('says when marking as reviewed fails after the sync', async () => {
    stubSubmit({ finish: false })

    await submitReview()

    expect(await screen.findByText('Synced, but Mark as reviewed failed', { exact: false })).toBeInTheDocument()
    expect(screen.getByText('Database is locked')).toBeInTheDocument()
  })

  it('neither syncs nor marks as reviewed when the submit fails', async () => {
    const posts = stubSubmit({ submit: false })

    await submitReview()

    expect(await screen.findByText('GitHub refused the review')).toBeInTheDocument()
    expect(posts).toEqual(STEPS.slice(0, 1))
  })
})

describe('ReviewPage code navigation', () => {
  const unit: Unit = {
    id: 7,
    revision_id: 2,
    path: 'app.py',
    old_path: null,
    module: 'app',
    kind: 'function',
    qualified_name: 'total',
    state: 'approved',
    change_type: 'modified',
    base_changed: false,
    approval_id: 'a1',
    row_approvable: true,
    rows_total: 2,
    rows_approved: 2,
    binary: false,
    image: false,
    todo: false,
    action: 'revoke',
    open_threads: 0,
    head_start: 1,
    head_end: 2,
  }
  const diff: UnitDiff = { unit_id: 7, mode: 'base', available_modes: ['base'], approved_text_unavailable: false, binary: false, unified: '', rows: [] }
  const answer = (unitId: number): AiChatMessage => ({
    id: 1,
    role: 'assistant',
    body: 'See [the total](#after:app.py:2).',
    snippets: [],
    lookups: [],
    comments: [],
    changes: [],
    links: [{ path: 'app.py', side: 'head', line: 2, unit_id: unitId }],
    provider_label: null,
    model: null,
    effort: null,
    created_at: '2026-11-09T10:00:05Z',
  })
  const source: SourceFile = { path: 'app.py', side: 'head', commit: 'b', text: 'def total(items):\n    return sum(items)\n', url: null }

  const changed: Unit = { ...unit, state: 'changed', approval_id: null, rows_approved: 0, todo: true, action: 'approve' }

  function serve({ toReview, linkedUnitId, all = [unit] }: { toReview: Unit[]; linkedUnitId: number; all?: Unit[] }) {
    let approved = false
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/reviews/3') {
          return Promise.resolve(Response.json(reviewWithTitle('feat: totals')))
        }
        if (url === '/api/reviews/3/approvals') {
          approved = true
          return Promise.resolve(Response.json({}))
        }
        if (url.startsWith('/api/reviews/3/units?')) {
          const lists = approved ? { all: [unit], toReview: [] } : { all, toReview }
          return Promise.resolve(Response.json(url.includes('filter=all') ? lists.all : lists.toReview))
        }
        if (url.startsWith('/api/reviews/3/units/7/diff')) {
          return Promise.resolve(Response.json(diff))
        }
        if (url.startsWith('/api/reviews/3/source?')) {
          return Promise.resolve(Response.json(source))
        }
        return Promise.resolve(Response.json(url === '/api/reviews/3/ai-chat' ? [answer(linkedUnitId)] : []))
      }),
    )
  }

  async function searchFor(text: string) {
    renderPage({ sidePanel: { label: 'conversation', count: 0, content: null } })
    const search = await screen.findByRole('searchbox', { name: 'Find units by module, name or path' })
    fireEvent.change(search, { target: { value: text } })
    expect(screen.getByRole('tab', { name: 'To review' })).toHaveAttribute('aria-selected', 'true')
    return search
  }

  beforeEach(() => {
    window.localStorage.setItem('bussola.unitFilter', 'todo')
    window.localStorage.setItem('bussola.sidePanelTab', 'chat')
    window.localStorage.setItem('bussola.sidePanelHidden', 'false')
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    window.localStorage.clear()
    vi.unstubAllGlobals()
  })

  it('shows every unit when a line of the review hidden by the view is opened, and focuses its unit', async () => {
    serve({ toReview: [], linkedUnitId: 7 })
    const search = await searchFor('nothing matches')

    fireEvent.click(await screen.findByText('the total'))

    await waitFor(() => { expect(screen.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true') })
    expect(search).toHaveValue('')
    await waitFor(() => { expect(document.getElementById('unit-7')).toHaveClass('focused') })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('expands the unit of a line hidden by the view when it was approved after every unit was listed', async () => {
    window.localStorage.setItem('bussola.unitFilter', 'all')
    serve({ toReview: [changed], all: [changed], linkedUnitId: 7 })
    renderPage({ sidePanel: { label: 'conversation', count: 0, content: null } })
    fireEvent.click(await screen.findByRole('tab', { name: 'To review' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    await waitFor(() => { expect(document.getElementById('unit-7')).not.toBeInTheDocument() })

    fireEvent.click(await screen.findByText('the total'))

    const card = within(await waitFor(() => {
      const element = document.getElementById('unit-7')
      expect(element).toHaveClass('focused')
      return element as HTMLElement
    }))
    expect(await card.findByText('Approved')).toBeInTheDocument()
    expect(card.getByRole('button', { name: 'Collapse unit' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('keeps the view when the unit of the line is already shown', async () => {
    serve({ toReview: [changed], linkedUnitId: 7 })
    const search = await searchFor('total')

    fireEvent.click(await screen.findByText('the total'))

    await waitFor(() => { expect(document.getElementById('unit-7')).toHaveClass('focused') })
    expect(screen.getByRole('tab', { name: 'To review' })).toHaveAttribute('aria-selected', 'true')
    expect(search).toHaveValue('total')
  })

  it('opens the source of a line whose unit is not in the reviewed revision and keeps the view', async () => {
    serve({ toReview: [], linkedUnitId: 99 })
    const search = await searchFor('nothing matches')

    fireEvent.click(await screen.findByText('the total'))

    const modal = await screen.findByRole('dialog', { name: 'app.py:2' })
    expect(await within(modal).findByRole('region', { name: 'Source of app.py' })).toHaveTextContent('def total(items):')
    expect(screen.getByRole('tab', { name: 'To review' })).toHaveAttribute('aria-selected', 'true')
    expect(search).toHaveValue('nothing matches')
  })

  it('shows every unit when a line hidden by the changed since approval filter is opened', async () => {
    window.localStorage.setItem('bussola.unitFilter', 'changed')
    serve({ toReview: [], linkedUnitId: 7 })
    renderPage({ sidePanel: { label: 'conversation', count: 0, content: null } })
    expect(await screen.findByRole('tab', { name: 'Changed since approval' })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('None of the units you approved changed since.')).toBeInTheDocument()

    fireEvent.click(await screen.findByText('the total'))

    await waitFor(() => { expect(screen.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true') })
    await waitFor(() => { expect(document.getElementById('unit-7')).toHaveClass('focused') })
  })

  describe.each([
    { filter: 'since_last', label: 'Since my last review' },
    { filter: 'changed', label: 'Changed since approval' },
  ] as const)('with the $label filter', ({ filter, label }) => {
    function serveFiltered() {
      let list: (units: Unit[]) => void = () => undefined
      const filtered = new Promise<Unit[]>((resolve) => { list = resolve })
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          if (url === '/api/reviews/3') {
            return Promise.resolve(Response.json(reviewWithTitle('feat: totals')))
          }
          if (url.startsWith('/api/reviews/3/units?')) {
            return url.includes(`filter=${filter}`) ? filtered.then((units) => Response.json(units)) : Promise.resolve(Response.json([unit]))
          }
          if (url.startsWith('/api/reviews/3/units/7/diff')) {
            return Promise.resolve(Response.json(diff))
          }
          return Promise.resolve(Response.json(url === '/api/reviews/3/ai-chat' ? [answer(7)] : []))
        }),
      )
      return list
    }

    const withPanel = { sidePanel: { label: 'conversation', count: 0, content: null } }
    const linkToTotal: PendingLink = {
      key: 'link',
      ready: true,
      resolve: (units) => (units.some((listed) => listed.id === 7) ? { unitId: 7, elementId: 'unit-7' } : null),
    }

    async function openTheTotal() {
      await screen.findByText('the total')
      fireEvent.click(screen.getByText('the total'))
    }

    async function expectAllUnitsWithTotalFocused() {
      await waitFor(() => { expect(screen.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true') })
      await waitFor(() => { expect(document.getElementById('unit-7')).toHaveClass('focused') })
    }

    async function switchToFilterWhileItLoads() {
      window.localStorage.setItem('bussola.unitFilter', 'all')
      const list = serveFiltered()
      renderPage(withPanel)
      await waitFor(() => { expect(document.getElementById('unit-7')).toBeInTheDocument() })
      fireEvent.click(screen.getByRole('tab', { name: label }))
      expect(screen.getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true')
      return list
    }

    it('shows every unit when a line of a hidden unit is opened after the list loaded', async () => {
      window.localStorage.setItem('bussola.unitFilter', filter)
      serveFiltered()([])
      renderPage(withPanel)
      await waitFor(() => { expect(screen.getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true') })
      await waitFor(() => { expect(document.querySelector('main.units p.muted')).toBeInTheDocument() })

      await openTheTotal()

      await expectAllUnitsWithTotalFocused()
    })

    it('shows every unit when a line of a hidden unit is opened before the list loaded', async () => {
      window.localStorage.setItem('bussola.unitFilter', filter)
      const list = serveFiltered()
      renderPage(withPanel)
      expect(await screen.findByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true')

      await openTheTotal()
      list([])

      await expectAllUnitsWithTotalFocused()
    })

    it('shows every unit when a line of a hidden unit is opened while the list of the chosen filter loads', async () => {
      const list = await switchToFilterWhileItLoads()

      await openTheTotal()
      list([])

      await expectAllUnitsWithTotalFocused()
    })

    it('keeps the filter when the unit of a line opened while the list loads is in it', async () => {
      const list = await switchToFilterWhileItLoads()

      await openTheTotal()
      list([changed])

      await waitFor(() => { expect(document.getElementById('unit-7')).toHaveClass('focused') })
      expect(screen.getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true')
    })

    it('shows every unit when a link to a hidden unit arrives before the list loaded', async () => {
      window.localStorage.setItem('bussola.unitFilter', filter)
      const list = serveFiltered()
      renderPage({ ...withPanel, link: linkToTotal })
      list([])

      await expectAllUnitsWithTotalFocused()
    })

    it('shows every unit when a link to a hidden unit arrives after the list loaded', async () => {
      window.localStorage.setItem('bussola.unitFilter', filter)
      serveFiltered()([])
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const page = (link?: PendingLink) => (
        <QueryClientProvider client={client}>
          <ReviewPage reviewId={3} extensions={{ ...withPanel, link }} />
        </QueryClientProvider>
      )
      const { rerender } = render(page())
      await waitFor(() => { expect(document.querySelector('main.units p.muted')).toBeInTheDocument() })
      expect(screen.getByRole('tab', { name: label })).toHaveAttribute('aria-selected', 'true')

      rerender(page(linkToTotal))

      await expectAllUnitsWithTotalFocused()
    })
  })
})

describe('ReviewPage changed since approval filter', () => {
  const base: Unit = {
    id: 1,
    revision_id: 2,
    path: 'app.py',
    old_path: null,
    module: 'app',
    kind: 'function',
    qualified_name: 'first',
    state: 'approved',
    change_type: 'modified',
    base_changed: false,
    approval_id: 'a1',
    row_approvable: true,
    rows_total: 1,
    rows_approved: 1,
    binary: false,
    image: false,
    todo: false,
    action: 'revoke',
    open_threads: 0,
    head_start: 1,
    head_end: 2,
  }
  const approved = base
  const edited: Unit = { ...base, id: 2, qualified_name: 'second', state: 'changed', approval_id: 'a2', rows_approved: 0, todo: true, action: 'approve', head_start: 4, head_end: 5 }
  const editedToo: Unit = { ...edited, id: 3, qualified_name: 'third', approval_id: 'a3', head_start: 7, head_end: 8 }
  const added: Unit = { ...base, id: 4, qualified_name: 'fourth', state: 'new', change_type: 'added', approval_id: null, rows_approved: 0, todo: true, action: 'approve', head_start: 10, head_end: 11 }

  function serve(changed: Unit[]) {
    const unitUrls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/reviews/3') {
          return Promise.resolve(Response.json(reviewWithTitle('feat: filter')))
        }
        if (url.startsWith('/api/reviews/3/units?')) {
          unitUrls.push(url)
          return Promise.resolve(Response.json(url.includes('filter=changed') ? changed : [approved, edited, editedToo, added]))
        }
        if (/^\/api\/reviews\/3\/units\/\d+\/diff/.test(url)) {
          const unitId = Number(url.split('/')[5])
          return Promise.resolve(Response.json({ unit_id: unitId, mode: 'base', available_modes: ['base'], approved_text_unavailable: false, binary: false, unified: '', rows: [] }))
        }
        return Promise.resolve(Response.json([]))
      }),
    )
    return unitUrls
  }

  beforeEach(() => {
    window.localStorage.setItem('bussola.unitFilter', 'all')
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    window.localStorage.clear()
    vi.unstubAllGlobals()
  })

  it('lists only the approved units changed afterwards, remembers the choice and moves between them with the keyboard', async () => {
    const unitUrls = serve([edited, editedToo])
    const { container } = renderPage()
    await waitFor(() => { expect(container.querySelectorAll('article.unit-card')).toHaveLength(4) })

    fireEvent.click(screen.getByRole('tab', { name: 'Changed since approval' }))

    await waitFor(() => { expect(container.querySelectorAll('article.unit-card')).toHaveLength(2) })
    expect(unitUrls.at(-1)).toContain('filter=changed')
    expect(window.localStorage.getItem('bussola.unitFilter')).toBe('changed')
    expect(document.getElementById('unit-1')).not.toBeInTheDocument()
    expect(document.getElementById('unit-4')).not.toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'j' })
    await waitFor(() => { expect(document.getElementById('unit-3')).toHaveClass('focused') })
    fireEvent.keyDown(window, { key: 'k' })
    await waitFor(() => { expect(document.getElementById('unit-2')).toHaveClass('focused') })
  })

  it('says when none of the approved units changed', async () => {
    window.localStorage.setItem('bussola.unitFilter', 'changed')
    serve([])
    renderPage()

    expect(await screen.findByText('None of the units you approved changed since.')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Changed since approval' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('ReviewPage column of units', () => {
  const unit = (id: number, changeType: Unit['change_type']): Unit => ({
    id,
    revision_id: 2,
    path: 'app.py',
    old_path: null,
    module: 'app',
    kind: 'function',
    qualified_name: `unit_${String(id)}`,
    state: 'new',
    change_type: changeType,
    base_changed: false,
    approval_id: null,
    row_approvable: true,
    rows_total: 1,
    rows_approved: 0,
    binary: false,
    image: false,
    todo: true,
    action: 'approve',
    open_threads: 0,
    head_start: 1,
    head_end: 2,
  })

  function serveUnits(units: Unit[]) {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/reviews/3') {
          return Promise.resolve(Response.json(reviewWithTitle('feat: totals')))
        }
        if (url.startsWith('/api/reviews/3/units?')) {
          return Promise.resolve(Response.json(units))
        }
        return Promise.resolve(Response.json({ detail: 'not served' }, { status: 404 }))
      }),
    )
  }

  async function columnSides(): Promise<string> {
    await screen.findByText('unit_1')
    const column = document.querySelector<HTMLElement>('main.units')
    return column?.style.getPropertyValue('--unit-sides') ?? ''
  }

  afterEach(() => {
    act(() => { setDiffLayout(DEFAULT_DIFF_LAYOUT) })
    vi.unstubAllGlobals()
  })

  it('takes its width from the units and the diff layout, before any diff is loaded', async () => {
    act(() => { setDiffLayout({ layout: 'split', threshold: DEFAULT_DIFF_LAYOUT.threshold }) })
    serveUnits([unit(1, 'added')])
    renderPage()

    expect(await columnSides()).toBe('2')
    expect(document.querySelector('.diff-split')).toBeNull()

    act(() => { setDiffLayout({ layout: 'unified', threshold: DEFAULT_DIFF_LAYOUT.threshold }) })
    expect(await columnSides()).toBe('1')
  })

  it('keeps one side in the automatic layout when no unit changes lines in place', async () => {
    act(() => { setDiffLayout({ layout: 'auto', threshold: 600 }) })
    serveUnits([unit(1, 'added'), unit(2, 'removed')])
    renderPage()

    expect(await columnSides()).toBe('1')
  })
})

describe('ReviewPage on a very large pull request', () => {
  const FILES = 30
  const UNITS_PER_FILE = 10

  function largeUnit(id: number): Unit {
    const file = Math.floor(id / UNITS_PER_FILE)
    return {
      id,
      revision_id: 2,
      path: `pkg/module_${String(file)}.py`,
      old_path: null,
      module: `pkg.module_${String(file)}`,
      kind: 'function',
      qualified_name: `function_${String(id)}`,
      state: 'new',
      change_type: 'added',
      base_changed: false,
      approval_id: null,
      row_approvable: true,
      rows_total: 0,
      rows_approved: 0,
      binary: false,
      image: false,
      todo: true,
      action: 'approve',
      open_threads: 0,
      head_start: 1 + (id % UNITS_PER_FILE) * 20,
      head_end: 18 + (id % UNITS_PER_FILE) * 20,
    }
  }

  function serveLargeReview() {
    const units = Array.from({ length: FILES * UNITS_PER_FILE }, (_, id) => largeUnit(id))
    const diffUrls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/reviews/3') {
          return Promise.resolve(Response.json(reviewWithTitle('feat: everything at once')))
        }
        if (url.startsWith('/api/reviews/3/units?')) {
          return Promise.resolve(Response.json(units))
        }
        const diff = /^\/api\/reviews\/3\/units\/(\d+)\/diff/.exec(url)
        if (diff) {
          diffUrls.push(url)
          const row = (change: 'context' | 'added', index: number, text: string) => ({
            change,
            old_index: change === 'added' ? null : index,
            new_index: index,
            old_line: change === 'added' ? null : index + 1,
            new_line: index + 1,
            text,
            row_hash: change === 'added' ? text : null,
            approved: false,
            selection_id: null,
            placeholder: false,
          })
          const unified = 'diff --git a/pkg/module.py b/pkg/module.py\n--- a/pkg/module.py\n+++ b/pkg/module.py\n'
          const rows = [row('context', 0, 'import os'), row('added', 1, `def function_${diff[1]}():`)]
          return Promise.resolve(Response.json({ unit_id: Number(diff[1]), mode: 'base', available_modes: ['base'], approved_text_unavailable: false, binary: false, unified, rows }))
        }
        return Promise.resolve(Response.json([]))
      }),
    )
    return diffUrls
  }

  beforeEach(() => {
    window.localStorage.setItem('bussola.unitFilter', 'all')
    installIntersectionObserver()
  })

  afterEach(() => {
    window.localStorage.clear()
    vi.unstubAllGlobals()
  })

  it('lists every unit but loads only the diffs of the focused unit and of those that come near the screen', async () => {
    const diffUrls = serveLargeReview()
    const { container } = renderPage()

    await waitFor(() => { expect(container.querySelectorAll('article.unit-card')).toHaveLength(FILES * UNITS_PER_FILE) })
    await waitFor(() => { expect(container.querySelectorAll('table.diff')).toHaveLength(1) })
    const placeholders = [...container.querySelectorAll('.unit-body-placeholder')]
    expect(placeholders).toHaveLength(FILES * UNITS_PER_FILE - 1)
    expect(document.getElementById('unit-0')).toHaveClass('focused')
    expect(diffUrls).toEqual(['/api/reviews/3/units/0/diff'])

    for (const placeholder of placeholders.slice(0, 2)) {
      act(() => { bringNear(placeholder) })
    }

    await waitFor(() => { expect(container.querySelectorAll('table.diff')).toHaveLength(3) })
    expect(diffUrls).toEqual(['/api/reviews/3/units/0/diff', '/api/reviews/3/units/1/diff', '/api/reviews/3/units/2/diff'])
  })

  it('starts on the unit a tab was left on, loading only its diff, and reports where the focus moves', async () => {
    const diffUrls = serveLargeReview()
    const onFocusChange = vi.fn()
    Element.prototype.scrollIntoView = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ReviewPage reviewId={3} initialFocusedId={57} onFocusChange={onFocusChange} />
      </QueryClientProvider>,
    )

    await waitFor(() => { expect(document.getElementById('unit-57')).toHaveClass('focused') })
    await waitFor(() => { expect(diffUrls).toEqual(['/api/reviews/3/units/57/diff']) })
    expect(onFocusChange).toHaveBeenLastCalledWith(57)

    fireEvent.keyDown(window, { key: 'j' })

    await waitFor(() => { expect(onFocusChange).toHaveBeenLastCalledWith(58) })
  })
})

describe('ReviewPage bulk selection', () => {
  function selectableUnit(id: number, path: string, overrides: Partial<Unit> = {}): Unit {
    return {
      id,
      revision_id: 2,
      path,
      old_path: null,
      module: null,
      kind: 'function',
      qualified_name: `f${String(id)}`,
      state: 'new',
      change_type: 'modified',
      base_changed: false,
      approval_id: null,
      row_approvable: false,
      rows_total: 0,
      rows_approved: 0,
      binary: false,
      image: false,
      todo: true,
      action: 'approve',
      open_threads: 0,
      head_start: 1,
      head_end: 2,
      ...overrides,
    }
  }

  const approved: Partial<Unit> = { state: 'approved', approval_id: 'a2', todo: false, action: 'revoke' }
  const partial: Partial<Unit> = { state: 'partial', rows_total: 3, rows_approved: 1, row_approvable: true, kind: 'module', qualified_name: '' }

  interface Server {
    calls: { url: string; body: unknown }[]
    revision: typeof revision
    units: Unit[]
    failBulk: boolean
  }

  function serveSelection(): Server {
    const server: Server = {
      calls: [],
      revision,
      units: [selectableUnit(1, 'a.py'), selectableUnit(2, 'a.py', approved), selectableUnit(3, 'lib/b.py'), selectableUnit(4, 'lib/b.py', partial), selectableUnit(5, 'lib/c.py')],
      failBulk: false,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
        if (init?.method === 'POST' && url.includes('/approvals')) {
          server.calls.push({ url, body })
        }
        if (url === '/api/reviews/3') {
          return Promise.resolve(Response.json({ ...reviewWithTitle('feat: many units'), latest_revision: server.revision }))
        }
        if (url.startsWith('/api/reviews/3/units?')) {
          return Promise.resolve(Response.json(server.units))
        }
        if (url.includes('/diff')) {
          return new Promise(() => undefined)
        }
        if (url === '/api/reviews/3/approvals/bulk' || url === '/api/reviews/3/approvals/bulk-revoke') {
          if (server.failBulk) {
            return Promise.resolve(Response.json({ detail: 'Units not found in this revision: 1' }, { status: 404 }))
          }
          const ids = (body as { unit_ids: number[] }).unit_ids
          const key = url.endsWith('bulk') ? 'approved_unit_ids' : 'revoked_unit_ids'
          return Promise.resolve(Response.json({ approvals: [], row_approvals: [], [key]: ids, skipped_unit_ids: [] }))
        }
        if (url === '/api/reviews/3/sync') {
          return Promise.resolve(Response.json(synced))
        }
        return Promise.resolve(Response.json([]))
      }),
    )
    return server
  }

  function checkbox(name: string): HTMLInputElement {
    return screen.getByRole('checkbox', { name })
  }

  function bar() {
    return screen.getByRole('toolbar', { name: 'Selected units' })
  }

  beforeEach(() => {
    window.localStorage.setItem('bussola.unitFilter', 'all')
    installIntersectionObserver()
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    window.localStorage.clear()
    vi.unstubAllGlobals()
  })

  it('shows no bar until a unit is selected, then counts what can be approved and revoked', async () => {
    serveSelection()
    renderPage()
    await screen.findByRole('checkbox', { name: 'Select f1' })

    expect(screen.queryByRole('toolbar', { name: 'Selected units' })).not.toBeInTheDocument()

    fireEvent.click(checkbox('Select f1'))
    fireEvent.click(checkbox('Select f2'))

    expect(within(bar()).getByText('2 units selected')).toBeInTheDocument()
    expect(within(bar()).getByRole('button', { name: 'Approve (1)' })).toBeEnabled()
    expect(within(bar()).getByRole('button', { name: 'Revoke (1)' })).toBeEnabled()
    expect(document.getElementById('unit-1')).toHaveClass('selected')
  })

  it('approves the selected units that need it in one request and clears the selection', async () => {
    const server = serveSelection()
    renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select f1' }))
    fireEvent.click(checkbox('Select f2'))
    fireEvent.click(checkbox('Select f5'))

    fireEvent.click(within(bar()).getByRole('button', { name: 'Approve (2)' }))

    expect(await screen.findByText('Approved 2 units.')).toBeInTheDocument()
    expect(server.calls).toEqual([{ url: '/api/reviews/3/approvals/bulk', body: { revision_id: 2, unit_ids: [5, 1] } }])
    expect(screen.queryByRole('toolbar', { name: 'Selected units' })).not.toBeInTheDocument()
    expect(checkbox('Select f1')).not.toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    expect(screen.queryByText('Approved 2 units.')).not.toBeInTheDocument()
  })

  it('revokes approvals and approved lines of the selected units without loading their diffs', async () => {
    const server = serveSelection()
    renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select the units of lib/b.py' }))
    fireEvent.click(checkbox('Select f2'))

    fireEvent.click(within(bar()).getByRole('button', { name: 'Revoke (2)' }))

    expect(await screen.findByText('Revoked your approval of 2 units.')).toBeInTheDocument()
    expect(server.calls).toEqual([{ url: '/api/reviews/3/approvals/bulk-revoke', body: { revision_id: 2, unit_ids: [4, 2] } }])
  })

  it('disables an action with nothing to do in the selection', async () => {
    serveSelection()
    renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select f2' }))

    expect(within(bar()).getByRole('button', { name: 'Approve (0)' })).toBeDisabled()

    fireEvent.click(checkbox('Select f2'))
    fireEvent.click(checkbox('Select f1'))

    expect(within(bar()).getByRole('button', { name: 'Revoke (0)' })).toBeDisabled()
  })

  it('keeps the selection and shows why when a bulk action fails', async () => {
    const server = serveSelection()
    server.failBulk = true
    renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select f1' }))

    fireEvent.click(within(bar()).getByRole('button', { name: 'Approve (1)' }))

    expect(await within(bar()).findByRole('alert')).toHaveTextContent('Units not found in this revision: 1')
    expect(checkbox('Select f1')).toBeChecked()
  })

  it('selects every unit under a folder of the file tree and shows partly selected folders and files', async () => {
    serveSelection()
    renderPage()
    const folder = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Select folder lib' })

    fireEvent.click(folder)

    expect(within(bar()).getByText('3 units selected')).toBeInTheDocument()
    expect(folder).toBeChecked()
    expect(checkbox('Select the units of lib/b.py')).toBeChecked()
    expect(checkbox('Select file lib/c.py')).toBeChecked()

    fireEvent.click(checkbox('Select f3'))

    expect(folder.indeterminate).toBe(true)
    expect(checkbox('Select file lib/b.py').indeterminate).toBe(true)
    expect(checkbox('Select the units of lib/b.py').indeterminate).toBe(true)
    expect(checkbox('Select file lib/c.py').indeterminate).toBe(false)

    fireEvent.click(folder)

    expect(folder).toBeChecked()
    expect(folder.indeterminate).toBe(false)

    fireEvent.click(folder)

    expect(screen.queryByRole('toolbar', { name: 'Selected units' })).not.toBeInTheDocument()
    expect(checkbox('Select file lib/b.py')).not.toBeChecked()
  })

  it('selects a range of units with shift-click', async () => {
    serveSelection()
    renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select f3' }))

    fireEvent.click(checkbox('Select f1'), { shiftKey: true })

    expect(within(bar()).getByText('4 units selected')).toBeInTheDocument()
    expect(checkbox('Select Module code')).toBeChecked()
    expect(checkbox('Select f2')).not.toBeChecked()

    fireEvent.click(checkbox('Select f5'), { shiftKey: true })

    expect(within(bar()).getByText('2 units selected')).toBeInTheDocument()
    expect(checkbox('Select f5')).not.toBeChecked()
    expect(checkbox('Select f1')).not.toBeChecked()
    expect(checkbox('Select f3')).toBeChecked()
  })

  it('selects the focused unit with x, approves the selection with a and clears it with Esc or the button', async () => {
    const server = serveSelection()
    renderPage()
    await screen.findByRole('checkbox', { name: 'Select f1' })

    fireEvent.keyDown(window, { key: 'x' })
    expect(checkbox('Select f3')).toBeChecked()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(checkbox('Select f3')).not.toBeChecked()

    fireEvent.keyDown(window, { key: 'x' })
    fireEvent.click(within(bar()).getByRole('button', { name: 'Clear selection' }))
    expect(screen.queryByRole('toolbar', { name: 'Selected units' })).not.toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'j' })
    fireEvent.keyDown(window, { key: 'j' })
    fireEvent.keyDown(window, { key: 'x' })
    fireEvent.keyDown(window, { key: 'a' })

    await waitFor(() => { expect(server.calls).toEqual([{ url: '/api/reviews/3/approvals/bulk', body: { revision_id: 2, unit_ids: [5] } }]) })
  })

  it('approves or revokes only the focused unit with a when nothing is selected', async () => {
    const server = serveSelection()
    renderPage()
    await screen.findByRole('checkbox', { name: 'Select f1' })

    fireEvent.keyDown(window, { key: 'a' })

    await waitFor(() => { expect(server.calls).toEqual([{ url: '/api/reviews/3/approvals', body: { unit_id: 3 } }]) })
  })

  it('leaves Esc to an open dialog', async () => {
    serveSelection()
    renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select f1' }))
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    const inside = document.createElement('button')
    dialog.append(inside)
    document.body.append(dialog)

    fireEvent.keyDown(inside, { key: 'Escape' })

    expect(checkbox('Select f1')).toBeChecked()
    dialog.remove()
  })

  it('acts only on selected units still listed, and clears the selection when a new revision arrives', async () => {
    const server = serveSelection()
    renderPage()
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select f1' }))
    fireEvent.click(checkbox('Select f5'))

    fireEvent.change(screen.getAllByRole('searchbox', { name: 'Find units by module, name or path' })[0], { target: { value: 'f1' } })

    await waitFor(() => { expect(within(bar()).getByText('1 unit selected')).toBeInTheDocument() })

    fireEvent.change(screen.getAllByRole('searchbox', { name: 'Find units by module, name or path' })[0], { target: { value: '' } })
    await waitFor(() => { expect(within(bar()).getByText('2 units selected')).toBeInTheDocument() })

    server.revision = { ...revision, id: 7, number: 2 }
    server.units = server.units.map((unit) => ({ ...unit, id: unit.id + 100, revision_id: 7 }))
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }))

    expect(await screen.findByText('A new revision arrived, so the selection was cleared.')).toBeInTheDocument()
    expect(screen.queryByRole('toolbar', { name: 'Selected units' })).not.toBeInTheDocument()
    expect(checkbox('Select f1')).not.toBeChecked()
  })

  it('still approves a whole file from its header', async () => {
    const server = serveSelection()
    renderPage()

    const header = (await screen.findByRole('heading', { name: 'a.py' })).closest('.file-header')
    fireEvent.click(within(header as HTMLElement).getByRole('button', { name: 'Approve file' }))

    await waitFor(() => { expect(server.calls).toEqual([{ url: '/api/reviews/3/approvals', body: { path: 'a.py' } }]) })
  })
})
