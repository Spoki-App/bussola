import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { navigate, reviewIdFromPath, reviewPath, usePathname } from '../navigation'
import { setDisplayMode } from '../test/matchMedia'
import { useTabbedDisplay } from './displayMode'
import { reviewIdOfKey } from './reviewCache'
import { ReviewLink } from './ReviewLink'
import { ReviewTabs } from './ReviewTabs'
import { GITHUB_SYNC_INTERVAL_MS } from '../api/forge'
import { FakeEventSource } from '../test/eventSource'
import { LISTENED_CHECK_INTERVAL_MS } from './checkSchedule'
import { TAB_CHECK_TICK_MS } from './tabChecks'
import { GROUP_DRAG_TYPE, TAB_CHANNEL, TAB_DRAG_TYPE, useTabDropInWindow, windowId } from './tabDrag'
import { TABS_KEY, createTabStore, type TabStore } from './tabStore'
import type { ReviewDetail } from '../api/types'
import { announceReceived, autoReceiveGate, claimLease } from '../review/autoReceive'
import { setAutoSync, setReviewAutoSync } from '../settings/autoSync'
import { WARM_TABS, useReviewTab, useReviewTabs } from './useReviewTabs'

if (!('DragEvent' in window)) {
  Object.defineProperty(window, 'DragEvent', { value: class DragEvent extends MouseEvent {}, configurable: true })
}

function Harness({ store }: { store: TabStore }) {
  const reviewId = reviewIdFromPath(usePathname())
  const inApp = !useTabbedDisplay()
  const tabs = useReviewTabs(reviewId, inApp, store)
  const dropping = useTabDropInWindow(inApp ? tabs.drop : null, tabs.list.tabs.length)
  return (
    <>
      {inApp && <ReviewTabs list={tabs.list} activeId={reviewId} onClose={tabs.close} onReopen={tabs.reopen} onDrop={tabs.drop} groups={tabs.groups} dropping={dropping} />}
      <output aria-label="page">{reviewId === null ? 'home' : `review ${String(reviewId)}`}</output>
      <ReviewLink reviewId={7}>Open review 7</ReviewLink>
    </>
  )
}

function renderTabs(store: TabStore = createTabStore(), client = new QueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <Harness store={store} />
    </QueryClientProvider>,
  )
  return { store, client }
}

function visit(reviewId: number) {
  act(() => { navigate(reviewPath(reviewId)) })
}

function shownTabs(): string[] {
  const bar = screen.queryByRole('navigation', { name: 'Open reviews' })
  return bar ? within(bar).queryAllByRole('listitem').map((item) => within(item).getByRole('link').textContent) : []
}

function transfer(entries: Record<string, string> = {}) {
  const data = new Map(Object.entries(entries))
  return {
    get types() {
      return [...data.keys()]
    },
    getData: (type: string) => data.get(type) ?? '',
    setData: (type: string, value: string) => { data.set(type, value) },
    dropEffect: 'none',
    effectAllowed: 'all',
  }
}

function fromWindow(source: string, reviewId: number, label = '') {
  return transfer({ [TAB_DRAG_TYPE]: JSON.stringify({ tab: { reviewId, label }, source }) })
}

function tabBar(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Open reviews' })
}

function layOutTabs() {
  within(tabBar()).getAllByRole('listitem').forEach((item, index) => {
    vi.spyOn(item, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: index * 100, y: 0, width: 100, height: 30 }))
  })
}

function listen() {
  const messages: unknown[] = []
  const channel = new BroadcastChannel(TAB_CHANNEL)
  channel.onmessage = (event: MessageEvent) => { messages.push(event.data) }
  return { messages, close: () => { channel.close() } }
}

function settle() {
  return act(() => new Promise((resolve) => setTimeout(resolve, 20)))
}

function page(): string {
  return screen.getByRole('status', { name: 'page' }).textContent
}

function seedReviewData(client: QueryClient, reviewId: number) {
  client.setQueryData(['review', reviewId], { id: reviewId })
  client.setQueryData(['units', reviewId, 2, 'all'], [])
  client.setQueryData(['diff', reviewId, 1, 'base', 'v'], { rows: [] })
  client.setQueryData(['threads', reviewId, 2], [])
}

function cachedReviews(client: QueryClient): number[] {
  const ids = client.getQueryCache().getAll().flatMap((query) => reviewIdOfKey(query.queryKey) ?? [])
  return [...new Set(ids)].sort((first, second) => first - second)
}

function stubDialogs() {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.open = false
  }
}

describe('review tabs', () => {
  beforeEach(() => {
    localStorage.clear()
    act(() => { navigate('/') })
  })

  afterEach(() => {
    setDisplayMode('browser')
  })

  it('opens a tab for every review shown and switches between them', () => {
    const { store } = renderTabs()
    expect(shownTabs()).toEqual([])

    visit(4)
    visit(9)
    act(() => { store.label(4, 'demo#4 Add totals') })

    expect(shownTabs()).toEqual(['demo#4 Add totals', 'Review 9'])
    expect(screen.getByRole('link', { name: 'Review 9' })).toHaveAttribute('aria-current', 'page')

    fireEvent.click(screen.getByRole('link', { name: 'demo#4 Add totals' }))

    expect(page()).toBe('review 4')
    expect(screen.getByRole('link', { name: 'demo#4 Add totals' })).toHaveAttribute('aria-current', 'page')
  })

  it('moves to the next tab when the shown one is closed, home after the last, and reopens the last closed', () => {
    renderTabs()
    visit(1)
    visit(2)
    visit(3)
    fireEvent.click(screen.getByRole('link', { name: 'Review 2' }))

    fireEvent.click(screen.getByRole('button', { name: 'Close Review 2' }))

    expect(page()).toBe('review 3')
    expect(shownTabs()).toEqual(['Review 1', 'Review 3'])

    fireEvent.click(screen.getByRole('button', { name: 'Close Review 1' }))

    expect(page()).toBe('review 3')

    fireEvent.click(screen.getByRole('button', { name: 'Close Review 3' }))

    expect(page()).toBe('home')
    expect(shownTabs()).toEqual([])

    expect(screen.getByRole('button', { name: 'Reopen closed tab' })).toHaveAttribute('title', 'Reopen closed tab: Review 3')
    fireEvent.click(screen.getByRole('button', { name: 'Reopen closed tab' }))

    expect(page()).toBe('review 3')
    expect(shownTabs()).toEqual(['Review 3'])
  })

  it('goes to the home page from the + at the end of the tabs, keeping the tabs, and leaves a modified click to the browser', () => {
    renderTabs()
    visit(1)
    visit(2)
    const home = screen.getByRole('link', { name: 'Home page' })

    expect(home).toHaveAttribute('href', '/')
    expect(fireEvent.click(home, { metaKey: true })).toBe(true)
    expect(page()).toBe('review 2')

    expect(fireEvent.click(home)).toBe(false)
    expect(page()).toBe('home')
    expect(shownTabs()).toEqual(['Review 1', 'Review 2'])
  })

  it('closes a tab with the middle mouse button', () => {
    renderTabs()
    visit(1)
    visit(2)

    fireEvent(screen.getByRole('link', { name: 'Review 1' }), new MouseEvent('auxclick', { bubbles: true, button: 1 }))

    expect(shownTabs()).toEqual(['Review 2'])
    expect(page()).toBe('review 2')
  })

  it('keeps only review ids and labels across a reload', () => {
    const { store } = renderTabs()
    visit(5)
    visit(6)
    act(() => {
      store.label(5, 'demo#5 Fix')
      store.remember(5, { focusedUnitId: 12, anchor: { unitId: 12, offset: 40 } })
      store.close(6)
    })

    expect(JSON.parse(localStorage.getItem(TABS_KEY) ?? 'null')).toEqual({ tabs: [{ reviewId: 5, label: 'demo#5 Fix' }], closed: [{ reviewId: 6, label: '' }], groups: [] })
    expect(createTabStore().list()).toEqual(store.list())
  })

  it('remembers the view of open tabs only, in memory', () => {
    const store = createTabStore(() => ({ tabs: [], closed: [], groups: [] }), () => undefined)
    store.open(5)
    store.remember(5, { focusedUnitId: 12 })
    store.remember(5, { anchor: { unitId: 14, offset: -20 } })
    store.remember(8, { focusedUnitId: 3 })

    expect(store.view(5)).toEqual({ focusedUnitId: 12, anchor: { unitId: 14, offset: -20 } })
    expect(store.view(8)).toEqual({ focusedUnitId: null, anchor: null })

    store.close(5)
    store.reopen()

    expect(store.view(5)).toEqual({ focusedUnitId: null, anchor: null })
  })

  it(`drops the cached data of every review but the shown one and the ${String(WARM_TABS)} most recently used tabs`, () => {
    const client = new QueryClient()
    client.setQueryData(['repos'], [])
    client.setQueryData(['reviews', 1], [])
    renderTabs(createTabStore(), client)

    for (const reviewId of [1, 2, 3, 4, 5]) {
      seedReviewData(client, reviewId)
      visit(reviewId)
    }

    expect(cachedReviews(client)).toEqual([3, 4, 5])
    expect(client.getQueryData(['repos'])).toEqual([])
    expect(client.getQueryData(['reviews', 1])).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Close Review 4' }))

    expect(cachedReviews(client)).toEqual([3, 5])

    act(() => { navigate('/') })

    expect(cachedReviews(client)).toEqual([3, 5])
  })

  it('keeps settled mutations of warm reviews and AI calls still running for cold ones', async () => {
    const client = new QueryClient()
    renderTabs(createTabStore(), client)
    let finish: () => void = () => undefined
    const running = client.getMutationCache().build(client, { mutationKey: ['send-ai-chat', 1], mutationFn: () => new Promise<void>((resolve) => { finish = resolve }) })
    const done = client.getMutationCache().build(client, { mutationKey: ['rate-impact', 1], mutationFn: () => Promise.resolve() })
    visit(1)
    const runningCall = running.execute(undefined)
    await act(() => done.execute(undefined))

    for (const reviewId of [2, 3, 4]) {
      visit(reviewId)
    }

    expect(client.getMutationCache().getAll()).toEqual([running])
    finish()
    await runningCall
  })

  it('leaves tabs to the app window in tabbed display mode and opens reviews in a new tab', () => {
    act(() => { setDisplayMode('tabbed') })
    const { store } = renderTabs()

    visit(3)

    expect(screen.queryByRole('navigation', { name: 'Open reviews' })).toBeNull()
    expect(store.list().tabs).toEqual([])
    expect(screen.getByRole('link', { name: 'Open review 7' })).toHaveAttribute('target', '_blank')

    act(() => { setDisplayMode('standalone') })

    expect(screen.getByRole('link', { name: 'Open review 7' })).not.toHaveAttribute('target')
    expect(shownTabs()).toEqual(['Review 3'])
  })
})

describe('dragging review tabs between windows', () => {
  beforeEach(() => {
    localStorage.clear()
    act(() => { navigate('/') })
  })

  it('places a tab dropped from another window where it is dropped, shows it, and tells that window', async () => {
    const other = listen()
    renderTabs()
    visit(1)
    visit(2)
    layOutTabs()

    fireEvent.dragOver(tabBar(), { dataTransfer: fromWindow('other', 5, 'demo#5 Fix totals'), clientX: 120 })

    expect(within(tabBar()).getAllByRole('listitem')[1]).toHaveClass('drop-before')

    fireEvent.drop(tabBar(), { dataTransfer: fromWindow('other', 5, 'demo#5 Fix totals'), clientX: 120 })

    expect(shownTabs()).toEqual(['Review 1', 'demo#5 Fix totals', 'Review 2'])
    expect(page()).toBe('review 5')
    expect(tabBar()).not.toHaveClass('dropping')
    await waitFor(() => { expect(other.messages).toEqual([{ reviewIds: [5], source: 'other' }]) })
    other.close()
  })

  it('takes away a tab moved to another window without offering to reopen it', async () => {
    renderTabs()
    visit(1)
    visit(2)
    const elsewhere = new BroadcastChannel(TAB_CHANNEL)

    elsewhere.postMessage({ reviewIds: [1], source: 'other' })
    await settle()

    expect(shownTabs()).toEqual(['Review 1', 'Review 2'])

    elsewhere.postMessage({ reviewIds: [2], source: windowId })
    await waitFor(() => { expect(shownTabs()).toEqual(['Review 1']) })

    expect(page()).toBe('review 1')
    expect(screen.queryByRole('button', { name: 'Reopen closed tab' })).not.toBeInTheDocument()
    elsewhere.close()
  })

  it('moves a tab along the bar of its own window, staying on the same review and telling no other window', async () => {
    const others = listen()
    renderTabs()
    visit(1)
    visit(2)
    visit(3)
    layOutTabs()
    const dragged = transfer()

    fireEvent.dragStart(screen.getByRole('link', { name: 'Review 3' }), { dataTransfer: dragged })
    fireEvent.dragOver(document.body, { dataTransfer: dragged })

    expect(tabBar()).not.toHaveClass('dropping')

    fireEvent.drop(tabBar(), { dataTransfer: dragged, clientX: 10 })
    fireEvent.dragEnd(screen.getByRole('link', { name: 'Review 3' }), { dataTransfer: dragged })
    await settle()

    expect(shownTabs()).toEqual(['Review 3', 'Review 1', 'Review 2'])
    expect(page()).toBe('review 3')
    expect(others.messages).toEqual([])
    others.close()
  })

  it('takes a tab dropped anywhere in a window without tabs, marking the bar while the tab is over the window', () => {
    renderTabs()

    fireEvent.dragOver(document.body, { dataTransfer: fromWindow('other', 5) })

    expect(tabBar()).toHaveClass('dropping')

    fireEvent.drop(document.body, { dataTransfer: fromWindow('other', 5) })

    expect(shownTabs()).toEqual(['Review 5'])
    expect(page()).toBe('review 5')
    expect(tabBar()).not.toHaveClass('dropping')
  })

  it('ignores what is dragged in from other programs', () => {
    renderTabs()
    visit(1)

    fireEvent.dragOver(document.body, { dataTransfer: transfer({ 'text/uri-list': 'https://example.com' }) })
    fireEvent.drop(tabBar(), { dataTransfer: transfer({ 'text/uri-list': 'https://example.com' }) })

    expect(tabBar()).not.toHaveClass('dropping')
    expect(shownTabs()).toEqual(['Review 1'])
  })
})

describe('the state of a review on its tab', () => {
  const counts = { new: 1, changed: 1, partial: 0, removed: 0, approved: 2, approved_moved: 0 }

  beforeEach(() => {
    localStorage.clear()
    act(() => { navigate('/') })
  })

  afterEach(() => {
    window.localStorage.clear()
    act(() => { setAutoSync(true) })
    vi.unstubAllGlobals()
  })

  it('shows the progress as a line, an icon for open threads and one for a needed sync', () => {
    const { store } = renderTabs()
    visit(1)
    visit(2)

    act(() => { store.status(1, { counts, approved: 2, total: 4, openThreads: 3, toSend: 1, newCommits: true, pullRequest: true, pullState: 'open', approval: null }) })
    act(() => { store.status(2, { counts, approved: 2, total: 4, openThreads: 0, toSend: 0, newCommits: false, pullRequest: false, pullState: 'open', approval: null }) })

    const [first, second] = within(tabBar()).getAllByRole('listitem')
    expect(within(first).getByRole('progressbar', { name: 'Progress of Review 1' })).toHaveAttribute('aria-valuenow', '50')
    expect(within(first).getByRole('img', { name: '3 open threads' })).toBeInTheDocument()
    expect(within(first).getByRole('img', { name: 'Needs a sync: 1 comment to send, new commits on GitHub' })).toBeInTheDocument()
    expect(within(second).getByRole('progressbar')).toBeInTheDocument()
    expect(within(second).queryByRole('img')).toBeNull()
    expect(shownTabs()).toEqual(['Review 1', 'Review 2'])
  })

  it('marks a tab whose pull request is approved or has changes requested', () => {
    const { store } = renderTabs()
    const status = { counts, approved: 2, total: 4, openThreads: 0, toSend: 0, newCommits: false, pullRequest: true, pullState: 'open' } as const
    visit(1)
    visit(2)
    visit(3)
    act(() => {
      store.status(1, { ...status, approval: 'approved' })
      store.status(2, { ...status, approval: 'changes_requested' })
      store.status(3, { ...status, approval: null })
    })

    const [approved, changes, none] = within(tabBar()).getAllByRole('listitem')
    expect(within(approved).getByRole('img', { name: 'Pull request approved on GitHub' })).toBeInTheDocument()
    expect(within(changes).getByRole('img', { name: 'Changes requested on GitHub' })).toBeInTheDocument()
    expect(within(none).queryByRole('img')).toBeNull()
  })

  it('marks a tab with auto-sync off, and turns it on and off from the tab menu', () => {
    stubDialogs()
    const { store } = renderTabs()
    visit(1)
    visit(2)
    act(() => {
      for (const id of [1, 2]) {
        store.status(id, { counts, approved: 2, total: 4, openThreads: 0, toSend: 0, newCommits: false, pullRequest: true, pullState: 'open', approval: null })
      }
    })
    const choose = (name: string) => {
      fireEvent.contextMenu(screen.getByRole('link', { name: 'Review 1' }), { clientX: 10, clientY: 10 })
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Actions for Review 1' })).getByRole('button', { name }))
    }
    expect(within(tabBar()).queryByRole('img', { name: 'Auto-sync is off' })).toBeNull()

    choose('Turn off auto-sync')

    const [first, second] = within(tabBar()).getAllByRole('listitem')
    expect(within(first).getByRole('img', { name: 'Auto-sync is off' })).toBeInTheDocument()
    expect(within(second).queryByRole('img')).toBeNull()

    choose('Turn on auto-sync')

    expect(within(tabBar()).queryByRole('img', { name: 'Auto-sync is off' })).toBeNull()
  })

  it('marks a tab whose pull request is merged or closed, apart from one still open', () => {
    const { store } = renderTabs()
    visit(1)
    visit(2)
    visit(3)
    act(() => {
      store.label(1, 'demo#1 Add totals')
      store.status(1, { counts, approved: 2, total: 4, openThreads: 0, toSend: 0, newCommits: false, pullRequest: true, pullState: 'merged', approval: null })
      store.status(2, { counts, approved: 2, total: 4, openThreads: 0, toSend: 0, newCommits: false, pullRequest: true, pullState: 'closed', approval: null })
      store.status(3, { counts, approved: 2, total: 4, openThreads: 0, toSend: 0, newCommits: false, pullRequest: true, pullState: 'open', approval: null })
    })

    const [merged, closed, open] = within(tabBar()).getAllByRole('listitem')
    const mergedMark = within(merged).getByRole('img', { name: 'Pull request merged' })
    expect(mergedMark).toHaveAttribute('title', 'Pull request merged')
    expect(mergedMark).toHaveClass('pull-merged')
    expect(within(merged).queryByRole('img', { name: 'Pull request closed' })).toBeNull()
    expect(within(merged).getByRole('link', { name: 'demo#1 Add totals' })).toHaveAttribute('title', 'demo#1 Add totals\nPull request merged')
    expect(merged).toHaveClass('pull-finished')
    expect(within(merged).getByRole('progressbar')).toBeInTheDocument()

    const closedMark = within(closed).getByRole('img', { name: 'Pull request closed' })
    expect(closedMark).toHaveAttribute('title', 'Pull request closed')
    expect(closedMark).toHaveClass('pull-closed')
    expect(within(closed).queryByRole('img', { name: 'Pull request merged' })).toBeNull()
    expect(within(closed).getByRole('link', { name: 'Review 2' })).toHaveAttribute('title', 'Review 2\nPull request closed')

    expect(within(open).queryByRole('img')).toBeNull()
    expect(open).not.toHaveClass('pull-finished')
    expect(within(open).getByRole('link', { name: 'Review 3' })).toHaveAttribute('title', 'Review 3')
  })

  it('shows the state of the pull request first, before its open threads and comments still to send', () => {
    const { store } = renderTabs()
    visit(1)
    act(() => { store.status(1, { counts, approved: 2, total: 4, openThreads: 2, toSend: 1, newCommits: false, pullRequest: true, pullState: 'merged', approval: null }) })

    const marks = within(tabBar()).getAllByRole('img').map((mark) => mark.getAttribute('aria-label'))
    expect(marks).toEqual(['Pull request merged', '2 open threads', 'Needs a sync: 1 comment to send'])
  })

  it('keeps the merged mark on a tab in a group, active or not, and across a reload', () => {
    const { store } = renderTabs()
    visit(1)
    visit(2)
    act(() => {
      store.startGroup(1, 'g1')
      store.assign(2, 'g1')
      store.status(1, { counts, approved: 2, total: 4, openThreads: 0, toSend: 0, newCommits: false, pullRequest: true, pullState: 'merged', approval: null })
    })

    const grouped = within(tabBar()).getAllByRole('listitem').find((item) => item.classList.contains('review-tab') && within(item).queryByRole('link', { name: 'Review 1' }))
    expect(grouped).toHaveClass('grouped')
    expect(within(grouped as HTMLElement).getByRole('img', { name: 'Pull request merged' })).toBeInTheDocument()

    visit(1)
    expect(within(tabBar()).getByRole('img', { name: 'Pull request merged' })).toBeInTheDocument()
    expect(createTabStore().list().tabs.find((tab) => tab.reviewId === 1)?.status?.pullState).toBe('merged')
  })

  it('keeps on the tab what its review shows, with the new commits found on GitHub', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const store = createTabStore()
    act(() => { store.open(6) })
    const client = new QueryClient()
    client.setQueryData(['github-sync', 6, 'abc'], { new_commits: true })
    const review = {
      id: 6,
      counts,
      approved: 2,
      total: 4,
      open_threads: 1,
      unsent_comments: 2,
      pull_request: { url: 'https://github.com/demo/demo/pull/6' },
      latest_revision: { head_sha: 'abc' },
    } as unknown as ReviewDetail
    function Route() {
      useReviewTab(6, review, false, store)
      return null
    }

    render(
      <QueryClientProvider client={client}>
        <Route />
      </QueryClientProvider>,
    )

    expect(store.list().tabs[0].status).toEqual({ counts, approved: 2, total: 4, openThreads: 1, toSend: 2, newCommits: true, pullRequest: true, pullState: 'open', approval: null })
  })

  it('keeps on the tab that its pull request was merged, leaving out new commits it can no longer take', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const store = createTabStore()
    act(() => { store.open(6) })
    const client = new QueryClient()
    client.setQueryData(['github-sync', 6, 'abc'], { new_commits: true })
    const review = (state: string) => ({
      id: 6,
      counts,
      approved: 2,
      total: 4,
      open_threads: 0,
      unsent_comments: 0,
      pull_request: { url: 'https://github.com/demo/demo/pull/6', state },
      latest_revision: { head_sha: 'abc' },
    }) as unknown as ReviewDetail
    function Route({ state }: { state: string }) {
      useReviewTab(6, review(state), false, store)
      return null
    }

    const { rerender } = render(
      <QueryClientProvider client={client}>
        <Route state="OPEN" />
      </QueryClientProvider>,
    )
    expect(store.list().tabs[0].status).toMatchObject({ pullState: 'open', approval: null, newCommits: true })

    rerender(
      <QueryClientProvider client={client}>
        <Route state="MERGED" />
      </QueryClientProvider>,
    )
    expect(store.list().tabs[0].status).toMatchObject({ pullState: 'merged', approval: null, newCommits: false })

    rerender(
      <QueryClientProvider client={client}>
        <Route state="CLOSED" />
      </QueryClientProvider>,
    )
    expect(store.list().tabs[0].status).toMatchObject({ pullState: 'closed', approval: null, newCommits: false })
  })

  it('finds out in the background that a pull request was merged or closed, and stops asking GitHub about a merged one', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const asked: string[] = []
    const states: Record<number, string> = { 1: 'MERGED', 2: 'CLOSED', 3: 'OPEN' }
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.endsWith('/forge/sync')) {
        return Promise.resolve(Response.json({ changes: 0, new_commits: false, state: 'OPEN' }))
      }
      const id = Number(url.split('/').at(-1))
      return Promise.resolve(Response.json({ id, counts, approved: 2, total: 4, open_threads: 0, unsent_comments: 0, pull_request: { url: 'https://github.com/demo/demo/pull/1', state: states[id] } }))
    }))
    const { store } = renderTabs()
    visit(1)
    visit(2)
    visit(3)

    await act(async () => { await vi.advanceTimersByTimeAsync(TAB_CHECK_TICK_MS) })
    await waitFor(() => { expect(store.list().tabs[1].status?.pullState).toBe('closed') })
    expect(store.list().tabs[0].status?.pullState).toBe('merged')
    expect(within(tabBar()).getByRole('img', { name: 'Pull request merged' })).toBeInTheDocument()
    expect(within(tabBar()).getByRole('img', { name: 'Pull request closed' })).toBeInTheDocument()

    asked.length = 0
    await act(async () => { await vi.advanceTimersByTimeAsync(GITHUB_SYNC_INTERVAL_MS + TAB_CHECK_TICK_MS) })
    await waitFor(() => { expect(asked).toContain('GET /api/reviews/2') })

    expect(asked).toContain('GET /api/reviews/1')
    expect(asked).not.toContain('POST /api/reviews/1/forge/sync')
    expect(asked).toContain('POST /api/reviews/2/forge/sync')
    vi.useRealTimers()
  })

  it('keeps the merged mark when a later check of the tab fails', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('down', { status: 503 }))))
    const { store } = renderTabs()
    visit(1)
    visit(2)
    act(() => { store.status(1, { counts, approved: 2, total: 4, openThreads: 0, toSend: 0, newCommits: false, pullRequest: true, pullState: 'merged', approval: null }) })

    await act(async () => { await vi.advanceTimersByTimeAsync(TAB_CHECK_TICK_MS) })

    expect(store.list().tabs[0].status?.pullState).toBe('merged')
    expect(within(tabBar()).getByRole('img', { name: 'Pull request merged' })).toBeInTheDocument()
    vi.useRealTimers()
  })

  it('checks the tabs not on screen every few minutes, asking GitHub only for pull requests', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const asked: string[] = []
    const detail = (id: number, pullRequest: boolean) => ({ id, counts, approved: 2, total: 4, open_threads: id, unsent_comments: 1, pull_request: pullRequest ? { url: 'https://github.com/demo/demo/pull/1' } : null })
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? 'GET'} ${url}`)
      if (url.endsWith('/forge/sync')) {
        return Promise.resolve(Response.json({ changes: 0, new_commits: true, state: 'OPEN' }))
      }
      const id = Number(url.split('/').at(-1))
      return Promise.resolve(Response.json(detail(id, id === 1)))
    }))
    const { store } = renderTabs()
    visit(1)
    visit(2)
    visit(3)
    act(() => { store.status(2, { counts, approved: 0, total: 4, openThreads: 0, toSend: 0, newCommits: false, pullRequest: false, pullState: 'open', approval: null }) })

    await act(async () => { await vi.advanceTimersByTimeAsync(TAB_CHECK_TICK_MS) })
    await waitFor(() => { expect(store.list().tabs[1].status?.openThreads).toBe(2) })

    expect(asked.filter((call) => !call.includes('/reviews/3')).sort()).toEqual(['GET /api/reviews/1', 'GET /api/reviews/2', 'POST /api/reviews/1/forge/sync'])
    expect(store.list().tabs[0].status).toEqual({ counts, approved: 2, total: 4, openThreads: 1, toSend: 1, newCommits: true, pullRequest: true, pullState: 'open', approval: null })
    expect(within(tabBar()).getAllByRole('listitem')[0]).toContainElement(screen.getByRole('img', { name: 'Needs a sync: 1 comment to send, new commits on GitHub' }))

    asked.length = 0
    await act(async () => { await vi.advanceTimersByTimeAsync(TAB_CHECK_TICK_MS) })

    expect(asked).toEqual([])
    vi.useRealTimers()
  })

  it('checks no tab by itself while auto-sync is off', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ changes: 0, new_commits: true, state: 'OPEN' })))
    vi.stubGlobal('fetch', fetchMock)
    setAutoSync(false)
    renderTabs()
    visit(1)
    visit(2)

    await act(async () => { await vi.advanceTimersByTimeAsync(GITHUB_SYNC_INTERVAL_MS + TAB_CHECK_TICK_MS) })

    expect(fetchMock).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('leaves alone only the tabs with auto-sync off', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(Response.json(url.endsWith('/forge/sync') ? { changes: 0, new_commits: false, state: 'OPEN' } : { counts, approved: 2, total: 4, open_threads: 0, unsent_comments: 0, pull_request: null })),
    )
    vi.stubGlobal('fetch', fetchMock)
    setReviewAutoSync(1, false)
    renderTabs()
    visit(1)
    visit(2)
    visit(3)

    await act(async () => { await vi.advanceTimersByTimeAsync(GITHUB_SYNC_INTERVAL_MS + TAB_CHECK_TICK_MS) })

    const asked = fetchMock.mock.calls.map(([url]) => url)
    expect(asked).toContain('/api/reviews/2/forge/sync')
    expect(asked).not.toContain('/api/reviews/1/forge/sync')
    vi.useRealTimers()
  })

  it('keeps checking the tabs not on screen while the document is hidden', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(Response.json(url.endsWith('/forge/sync') ? { changes: 0, new_commits: false, state: 'OPEN' } : { counts, approved: 2, total: 4, open_threads: 0, unsent_comments: 0, pull_request: { url: 'https://github.com/demo/demo/pull/1' } })),
    )
    vi.stubGlobal('fetch', fetchMock)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    renderTabs()
    visit(1)
    visit(2)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    const syncsOfTabOne = () => fetchMock.mock.calls.filter(([url]) => url === '/api/reviews/1/forge/sync').length

    await act(async () => { await vi.advanceTimersByTimeAsync(TAB_CHECK_TICK_MS) })
    expect(syncsOfTabOne()).toBe(1)

    await act(async () => { await vi.advanceTimersByTimeAsync(GITHUB_SYNC_INTERVAL_MS) })
    expect(syncsOfTabOne()).toBe(2)

    visibility.mockRestore()
    hidden.mockRestore()
    vi.useRealTimers()
  })

  describe('with the events of GitHub', () => {
    const detail = (id: number) => ({ id, counts, approved: 2, total: 4, open_threads: id, unsent_comments: 0, pull_request: { url: 'https://github.com/demo/demo/pull/1' } })
    let asked: string[]

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
      FakeEventSource.install()
      asked = []
      vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
        asked.push(`${init?.method ?? 'GET'} ${url}`)
        return Promise.resolve(Response.json(url.endsWith('/forge/sync') ? { changes: 0, new_commits: false, state: 'OPEN' } : detail(Number(url.split('/').at(-1)))))
      }))
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    const send = (notice: unknown) => act(async () => {
      FakeEventSource.opened.at(-1)?.send(notice)
      await vi.advanceTimersByTimeAsync(0)
    })

    it('follows the open tabs and shows on a tab the change the server announces', async () => {
      const { store } = renderTabs()
      visit(1)
      visit(2)

      expect(FakeEventSource.opened.at(-1)?.url).toBe('/api/pulls/events?review=2&review=1')
      expect(FakeEventSource.opened.filter((source) => source.readyState === FakeEventSource.OPEN)).toHaveLength(1)

      await send({ type: 'synced', review_id: 1, result: { changes: 0, new_commits: true, state: 'OPEN' } })

      await waitFor(() => { expect(store.list().tabs[0].status?.newCommits).toBe(true) })
      expect(asked).toEqual(['GET /api/reviews/1'])
    })

    it('marks a tab merged or closed as soon as the server announces it', async () => {
      const states: Record<number, string> = { 1: 'OPEN', 2: 'OPEN' }
      vi.stubGlobal('fetch', vi.fn((url: string) => {
        const id = Number(url.split('/').at(-1))
        return Promise.resolve(Response.json({ ...detail(id), pull_request: { url: 'https://github.com/demo/demo/pull/1', state: states[id] } }))
      }))
      const { store } = renderTabs()
      visit(1)
      visit(2)
      visit(3)

      states[1] = 'MERGED'
      await send({ type: 'synced', review_id: 1, result: { changes: 0, new_commits: false, state: 'MERGED' } })
      await waitFor(() => { expect(store.list().tabs[0].status?.pullState).toBe('merged') })

      states[2] = 'CLOSED'
      await send({ type: 'synced', review_id: 2, result: { changes: 0, new_commits: false, state: 'CLOSED' } })
      await waitFor(() => { expect(store.list().tabs[1].status?.pullState).toBe('closed') })

      expect(within(tabBar()).getByRole('img', { name: 'Pull request merged' })).toBeInTheDocument()
      expect(within(tabBar()).getByRole('img', { name: 'Pull request closed' })).toBeInTheDocument()

      states[2] = 'OPEN'
      await send({ type: 'synced', review_id: 2, result: { changes: 0, new_commits: false, state: 'OPEN' } })
      await waitFor(() => { expect(store.list().tabs[1].status?.pullState).toBe('open') })
      expect(within(tabBar()).queryByRole('img', { name: 'Pull request closed' })).toBeNull()
    })

    it('does not listen while auto-sync is off, and starts again when it is turned on', () => {
      setAutoSync(false)
      renderTabs()
      visit(1)
      visit(2)

      expect(FakeEventSource.opened.filter((source) => source.readyState === FakeEventSource.OPEN)).toHaveLength(0)

      act(() => { setAutoSync(true) })

      expect(FakeEventSource.opened.filter((source) => source.readyState === FakeEventSource.OPEN).map((source) => source.url)).toEqual(['/api/pulls/events?review=2&review=1'])

      act(() => { setAutoSync(false) })

      expect(FakeEventSource.opened.filter((source) => source.readyState === FakeEventSource.OPEN)).toHaveLength(0)
    })

    it('listens only for the reviews with auto-sync on', () => {
      setReviewAutoSync(1, false)
      renderTabs()
      visit(1)
      visit(2)
      const listening = () => FakeEventSource.opened.filter((source) => source.readyState === FakeEventSource.OPEN).map((source) => source.url)

      expect(listening()).toEqual(['/api/pulls/events?review=2'])

      act(() => { setReviewAutoSync(1, true) })

      expect(listening()).toEqual(['/api/pulls/events?review=2&review=1'])
    })

    it('updates the review on screen without asking GitHub again', async () => {
      const { client } = renderTabs()
      visit(1)
      client.setQueryData(['github-sync', 1, 'abc'], { changes: 0, new_commits: false, state: 'OPEN' })
      client.setQueryData(['review', 1], detail(1))
      client.setQueryData(['units', 1], [])

      await send({ type: 'synced', review_id: 1, result: { changes: 1, new_commits: true, state: 'OPEN' } })

      expect(client.getQueryData(['github-sync', 1, 'abc'])).toEqual({ changes: 1, new_commits: true, state: 'OPEN' })
      expect(client.getQueryState(['review', 1])?.isInvalidated).toBe(true)
      expect(client.getQueryState(['units', 1])?.isInvalidated).toBe(true)
      expect(asked).toEqual([])
    })

    it('checks a tab less often while the server listens to it, and as before once it stops', async () => {
      renderTabs()
      visit(1)
      visit(2)
      const syncs = () => asked.filter((call) => call === 'POST /api/reviews/1/forge/sync').length
      const pass = (duration: number) => act(async () => { await vi.advanceTimersByTimeAsync(duration) })
      await pass(TAB_CHECK_TICK_MS)
      expect(syncs()).toBe(1)

      await send({ type: 'listening', review_id: 1, listening: true })
      await pass(GITHUB_SYNC_INTERVAL_MS + TAB_CHECK_TICK_MS)
      expect(syncs()).toBe(1)
      await pass(LISTENED_CHECK_INTERVAL_MS - GITHUB_SYNC_INTERVAL_MS)
      expect(syncs()).toBe(2)

      await send({ type: 'listening', review_id: 1, listening: false })
      await pass(GITHUB_SYNC_INTERVAL_MS + TAB_CHECK_TICK_MS)
      expect(syncs()).toBe(3)

      await send({ type: 'missed', review_id: 1 })
      await pass(TAB_CHECK_TICK_MS)
      expect(syncs()).toBe(4)
    })
  })

  describe('with new commits on a tab not on screen', () => {
    const PUSHED = { changes: 0, new_commits: true, state: 'OPEN' }
    let asked: string[]
    let heads: Map<number, string>
    let refresh: (id: number) => Promise<Response>

    const bringIn = (id: number) => {
      heads.set(id, 'new')
      return Promise.resolve(Response.json({ created: true, revision: { number: 2 }, warning: null }))
    }
    const received = () => asked.filter((call) => call.endsWith('/refresh {"fetch":true}')).map((call) => Number(call.split('/')[3]))
    const pass = (duration: number) => act(async () => { await vi.advanceTimersByTimeAsync(duration) })
    const pushed = (id: number) => act(async () => {
      FakeEventSource.opened.at(-1)?.send({ type: 'synced', review_id: id, result: PUSHED })
      await vi.advanceTimersByTimeAsync(0)
    })
    const newCommits = (store: TabStore, id: number) => store.list().tabs.find((tab) => tab.reviewId === id)?.status?.newCommits

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
      FakeEventSource.install()
      autoReceiveGate.reset()
      asked = []
      heads = new Map()
      refresh = bringIn
      vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
        asked.push(`${init?.method ?? 'GET'} ${url}${typeof init?.body === 'string' ? ` ${init.body}` : ''}`)
        const id = Number(url.split('/')[3])
        if (url.endsWith('/refresh')) {
          return refresh(id)
        }
        const head = heads.get(id) ?? 'old'
        const pull = { url: `https://github.com/demo/demo/pull/${String(id)}`, state: 'OPEN' }
        return Promise.resolve(Response.json(url.endsWith('/forge/sync')
          ? { ...PUSHED, new_commits: head === 'old' }
          : { id, counts, approved: 2, total: 4, open_threads: 0, unsent_comments: 0, pull_request: pull, latest_revision: { head_sha: head } }))
      }))
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('brings them in as soon as GitHub announces them, and leaves the tab on screen to its page', async () => {
      const { store, client } = renderTabs()
      visit(1)
      visit(2)
      client.setQueryData(['units', 1], [])

      await pushed(1)
      await waitFor(() => { expect(newCommits(store, 1)).toBe(false) })
      await pushed(2)

      expect(received()).toEqual([1])
      expect(client.getQueryState(['units', 1])?.isInvalidated).toBe(true)
    })

    it('brings them in when the periodic check finds them', async () => {
      const { store } = renderTabs()
      visit(1)
      visit(2)

      await pass(TAB_CHECK_TICK_MS)

      await waitFor(() => { expect(newCommits(store, 1)).toBe(false) })
      expect(received()).toEqual([1])
    })

    it('brings them in one tab at a time', async () => {
      const waiting: (() => void)[] = []
      refresh = (id) => new Promise((resolve) => { waiting.push(() => { void bringIn(id).then(resolve) }) })
      const { store } = renderTabs()
      visit(1)
      visit(2)
      visit(3)

      await pushed(1)
      await pushed(2)
      await waitFor(() => { expect(received()).toEqual([1]) })

      await act(async () => {
        waiting[0]()
        await vi.advanceTimersByTimeAsync(0)
      })
      await waitFor(() => { expect(received()).toEqual([1, 2]) })
      act(() => { waiting[1]() })
      await waitFor(() => { expect(newCommits(store, 2)).toBe(false) })
    })

    it('leaves a tab opened or paused while it waits its turn', async () => {
      const waiting: (() => void)[] = []
      refresh = (id) => new Promise((resolve) => { waiting.push(() => { void bringIn(id).then(resolve) }) })
      const { store } = renderTabs()
      visit(1)
      visit(2)
      visit(3)
      visit(4)
      await pushed(1)
      await pushed(2)
      await pushed(3)
      await waitFor(() => { expect(waiting).toHaveLength(1) })

      visit(2)
      act(() => { setReviewAutoSync(3, false) })
      act(() => { waiting[0]() })
      await waitFor(() => { expect(newCommits(store, 1)).toBe(false) })
      await pass(0)

      expect(received()).toEqual([1])
    })

    it('keeps the mark when they cannot be brought in, and tries again in three minutes even while it listens', async () => {
      refresh = () => Promise.resolve(Response.json({ created: false, revision: { number: 1 }, warning: 'Could not fetch (offline).' }))
      const { store } = renderTabs()
      visit(1)
      visit(2)
      act(() => { FakeEventSource.opened.at(-1)?.send({ type: 'listening', review_id: 1, listening: true }) })

      await pushed(1)
      await waitFor(() => { expect(received()).toEqual([1]) })
      await pass(TAB_CHECK_TICK_MS)
      expect(newCommits(store, 1)).toBe(true)
      expect(received()).toEqual([1])

      refresh = bringIn
      await pass(GITHUB_SYNC_INTERVAL_MS)
      await waitFor(() => { expect(newCommits(store, 1)).toBe(false) })
      expect(received()).toEqual([1, 1])
    })

    it('waits while another window keeps the review as it is', async () => {
      claimLease(1, 'old', 'another window', Date.now())
      const { store } = renderTabs()
      visit(1)
      visit(2)

      await pushed(1)

      await waitFor(() => { expect(newCommits(store, 1)).toBe(true) })
      await pass(0)
      expect(received()).toEqual([])
    })

    it('follows the commits another window brought in', async () => {
      claimLease(1, 'old', 'another window', Date.now())
      const { store } = renderTabs()
      visit(1)
      visit(2)
      await pushed(1)
      await waitFor(() => { expect(newCommits(store, 1)).toBe(true) })

      heads.set(1, 'new')
      act(() => { announceReceived({ reviewId: 1, source: 'another window' }) })

      await waitFor(() => { expect(newCommits(store, 1)).toBe(false) })
      expect(received()).toEqual([])
    })
  })
})

describe('tab groups in the bar', () => {
  beforeEach(() => {
    stubDialogs()
    localStorage.clear()
    act(() => { navigate('/') })
  })

  function bar(): string[] {
    return within(tabBar()).getAllByRole('listitem').map((item) => within(item).queryByRole('link')?.textContent ?? `[${within(item).getByRole('button').textContent}]`)
  }

  function openTabs(...reviewIds: number[]) {
    renderTabs()
    reviewIds.forEach(visit)
  }

  function tabMenu(name: string) {
    fireEvent.contextMenu(screen.getByRole('link', { name }), { clientX: 10, clientY: 10 })
    return within(screen.getByRole('dialog', { name: `Actions for ${name}` }))
  }

  function newGroup(tab: string, name: string) {
    fireEvent.click(tabMenu(tab).getByRole('button', { name: 'Add to new group' }))
    const field = screen.getByRole('textbox', { name: 'Group name' })
    fireEvent.change(field, { target: { value: name } })
    fireEvent.keyDown(field, { key: 'Enter' })
  }

  function groupMenu(name: RegExp) {
    fireEvent.contextMenu(screen.getByRole('button', { name }), { clientX: 10, clientY: 10 })
    return within(screen.getByRole('dialog', { name: /^Edit group/ }))
  }

  it('groups tabs from their menu, names the group, and takes a tab out again', () => {
    openTabs(1, 2, 3)

    newGroup('Review 2', 'Checkout')

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(bar()).toEqual(['Review 1', '[Checkout]', 'Review 2', 'Review 3'])

    fireEvent.click(tabMenu('Review 1').getByRole('button', { name: 'Add to Checkout' }))

    expect(bar()).toEqual(['[Checkout]', 'Review 2', 'Review 1', 'Review 3'])

    fireEvent.click(tabMenu('Review 2').getByRole('button', { name: 'Remove from group' }))

    expect(bar()).toEqual(['[Checkout]', 'Review 1', 'Review 2', 'Review 3'])
  })

  it('collapses a group, leaving its review, and expands it when one of its reviews is opened', () => {
    openTabs(1, 2, 3)
    newGroup('Review 3', 'Checkout')
    const label = screen.getByRole('button', { name: 'Group Checkout, 1 tab' })

    fireEvent.click(label)

    expect(label).toHaveAttribute('aria-expanded', 'false')
    expect(bar()).toEqual(['Review 1', 'Review 2', '[Checkout]'])
    expect(page()).toBe('review 2')

    visit(3)

    expect(label).toHaveAttribute('aria-expanded', 'true')
    expect(page()).toBe('review 3')
  })

  it('goes to the home page when the only tabs are in the group collapsed', () => {
    openTabs(1)
    newGroup('Review 1', 'Checkout')

    fireEvent.click(screen.getByRole('button', { name: /^Group Checkout/ }))

    expect(page()).toBe('home')
    expect(bar()).toEqual(['[Checkout]'])
  })

  it('changes the color of a group, ungroups its tabs and closes them all', () => {
    openTabs(1, 2, 3)
    newGroup('Review 1', 'Checkout')
    fireEvent.click(tabMenu('Review 3').getByRole('button', { name: 'Add to Checkout' }))

    fireEvent.click(groupMenu(/^Group Checkout/).getByRole('radio', { name: 'purple' }))

    expect(screen.getByRole('button', { name: /^Group Checkout/ }).closest('li')).toHaveClass('group-purple')

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close group' }))

    expect(bar()).toEqual(['Review 2'])
    expect(page()).toBe('review 2')

    newGroup('Review 2', 'Alone')
    fireEvent.click(groupMenu(/^Group Alone/).getByRole('button', { name: 'Ungroup' }))

    expect(bar()).toEqual(['Review 2'])
  })

  it('keeps groups across a reload', () => {
    openTabs(1, 2)
    newGroup('Review 2', 'Checkout')

    const reloaded = createTabStore()

    expect(reloaded.list().groups.map(({ name }) => name)).toEqual(['Checkout'])
    expect(reloaded.list().tabs.map((open) => open.group === reloaded.list().groups[0].id)).toEqual([false, true])
  })

  it('drags a tab into a group and the whole group along the bar', () => {
    openTabs(1, 2, 3)
    newGroup('Review 1', 'Checkout')
    layOutTabs()
    const dragged = transfer()

    fireEvent.dragStart(screen.getByRole('link', { name: 'Review 3' }), { dataTransfer: dragged })
    fireEvent.dragOver(tabBar(), { dataTransfer: dragged, clientX: 180 })

    expect(within(tabBar()).getAllByRole('listitem')[1]).toHaveClass('drop-after', 'drop-in-group')

    fireEvent.drop(tabBar(), { dataTransfer: dragged, clientX: 180 })
    fireEvent.dragEnd(screen.getByRole('link', { name: 'Review 3' }), { dataTransfer: dragged })

    expect(bar()).toEqual(['[Checkout]', 'Review 1', 'Review 3', 'Review 2'])

    layOutTabs()
    const whole = transfer()
    fireEvent.dragStart(screen.getByRole('button', { name: /^Group Checkout/ }), { dataTransfer: whole })
    fireEvent.drop(tabBar(), { dataTransfer: whole, clientX: 900 })
    fireEvent.dragEnd(screen.getByRole('button', { name: /^Group Checkout/ }), { dataTransfer: whole })

    expect(bar()).toEqual(['Review 2', '[Checkout]', 'Review 1', 'Review 3'])
  })

  it('takes a group dragged from another window with all its tabs and tells that window', async () => {
    const other = listen()
    openTabs(1)
    const group = { id: 'g', name: 'Checkout', color: 'blue', collapsed: false }
    const carried = transfer({ [GROUP_DRAG_TYPE]: JSON.stringify({ group, tabs: [{ reviewId: 5, label: '' }, { reviewId: 6, label: '' }], source: 'other' }) })

    fireEvent.drop(document.body, { dataTransfer: carried })

    expect(bar()).toEqual(['Review 1', '[Checkout]', 'Review 5', 'Review 6'])
    expect(page()).toBe('review 5')
    await waitFor(() => { expect(other.messages).toEqual([{ reviewIds: [5, 6], source: 'other' }]) })
    other.close()
  })
})
