import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { applyGitHubSync } from '../api/forge'
import type { PullStack, ReviewDetail } from '../api/types'
import { navigate, reviewIdFromPath, reviewPath, usePathname } from '../navigation'
import { STATE_ORDER } from '../review/logic'
import { ReviewTabs } from './ReviewTabs'
import { arrangeStack, requestStackOpening, takeStackOpening, type StartReview } from './stackOpening'
import { stackGroupId } from './stackTabs'
import { TAB_CHECK_TICK_MS } from './tabChecks'
import { EMPTY_TABS, tabLabel } from './tabList'
import { createTabStore, type TabStore } from './tabStore'
import { useReviewTab, useReviewTabs } from './useReviewTabs'

const GROUP = stackGroupId(1, 3)
const REVIEW = { id: 8, repo_id: 1, repo_name: 'demo' }

function stack(pulls: [number, number | null][]): PullStack {
  return {
    number: 3,
    repository: 'demo/demo',
    pulls: pulls.map(([number, reviewId], index) => ({ number, title: `Part ${String(number)}`, url: '', position: index + 1, review_id: reviewId })),
  }
}

function detail(id: number, number: number): ReviewDetail {
  const counts = Object.fromEntries(STATE_ORDER.map((state) => [state, 0]))
  return { id, repo_id: 1, repo_name: 'demo', head_ref: '', counts, approved: 0, total: 0, pull_request: { number, title: `Part ${String(number)}` } } as unknown as ReviewDetail
}

function starter(reviews: Partial<Record<number, number>>) {
  const started: number[] = []
  const start: StartReview = (_repoId, number) => {
    started.push(number)
    const id = reviews[number]
    return id === undefined ? Promise.reject(new Error('no head')) : Promise.resolve(detail(id, number))
  }
  return { start, started }
}

function newStore(): TabStore {
  const store = createTabStore(() => EMPTY_TABS, () => undefined)
  store.open(8)
  store.label(8, 'demo#8 Part 8')
  return store
}

function labels(store: TabStore): string[] {
  return store.list().tabs.map((tab) => `${tabLabel(tab)}${tab.group === GROUP ? ' *' : ''}`)
}

describe('arranging a stack', () => {
  it('opens every pull request of the stack in order, starting the reviews not there yet', async () => {
    const store = newStore()
    const { start, started } = starter({ 7: 21, 9: 23 })

    await arrangeStack(store, REVIEW, stack([[7, null], [8, 8], [9, null]]), true, start)

    expect(started).toEqual([7, 9])
    expect(labels(store)).toEqual(['1/3 demo#7 Part 7 *', '2/3 demo#8 Part 8 *', '3/3 demo#9 Part 9 *'])
    expect(store.list().groups).toEqual([{ id: GROUP, name: 'Part 7', color: 'grey', collapsed: false, stackPulls: [7, 8, 9] }])
  })

  it('opens another pull request of the same stack into the group it already has', async () => {
    const store = newStore()
    await arrangeStack(store, REVIEW, stack([[7, null], [8, 8], [9, null]]), true, starter({ 7: 21, 9: 23 }).start)
    const before = store.list()
    const { start, started } = starter({})

    await arrangeStack(store, { ...REVIEW, id: 23 }, stack([[7, 21], [8, 8], [9, 23]]), true, start)

    expect(started).toEqual([])
    expect(store.list()).toBe(before)
  })

  it('skips a pull request whose review cannot be started', async () => {
    const store = newStore()

    await arrangeStack(store, REVIEW, stack([[7, null], [8, 8], [9, null]]), true, starter({ 9: 23 }).start)

    expect(labels(store)).toEqual(['2/3 demo#8 Part 8 *', '3/3 demo#9 Part 9 *'])
  })

  it('on a later sync, opens a pull request added to the stack but not the ones closed by the user', async () => {
    const store = newStore()
    await arrangeStack(store, REVIEW, stack([[7, 21], [8, 8], [9, 23]]), true, starter({}).start)
    store.close(23)
    const { start, started } = starter({ 10: 25 })

    await arrangeStack(store, REVIEW, stack([[7, 21], [8, 8], [9, 23], [10, null]]), false, start)

    expect(started).toEqual([10])
    expect(labels(store)).toEqual(['1/4 demo#7 Part 7 *', '2/4 demo#8 Part 8 *', '4/4 demo#10 Part 10 *'])
  })

  it('opens the closed ones again when the user opens a pull request of the stack', async () => {
    const store = newStore()
    await arrangeStack(store, REVIEW, stack([[7, 21], [8, 8], [9, 23]]), true, starter({}).start)
    store.close(23)

    await arrangeStack(store, REVIEW, stack([[7, 21], [8, 8], [9, 23]]), true, starter({}).start)

    expect(labels(store)).toEqual(['1/3 demo#7 Part 7 *', '2/3 demo#8 Part 8 *', '3/3 demo#9 Part 9 *'])
  })

  it('takes a merged pull request out of the stack and counts only the open ones', async () => {
    const store = newStore()
    await arrangeStack(store, REVIEW, stack([[7, 21], [8, 8], [9, 23]]), true, starter({}).start)

    await arrangeStack(store, { ...REVIEW, id: 21 }, stack([[8, 8], [9, 23]]), false, starter({}).start)

    expect(labels(store)).toEqual(['demo#7 Part 7', '1/2 demo#8 Part 8 *', '2/2 demo#9 Part 9 *'])
  })

  it('takes the tab out of the stack when its pull request left it', async () => {
    const store = newStore()
    await arrangeStack(store, REVIEW, stack([[7, 21], [8, 8]]), true, starter({}).start)

    await arrangeStack(store, REVIEW, null, false, starter({}).start)

    expect(labels(store)).toEqual(['demo#8 Part 8', '1/2 demo#7 Part 7 *'])
  })

  it('opens nothing from a pull request that is no longer in the stack', async () => {
    const store = newStore()
    const { start, started } = starter({ 7: 21 })

    await arrangeStack(store, REVIEW, stack([[7, null], [9, 23]]), true, start)

    expect(started).toEqual([])
    expect(labels(store)).toEqual(['demo#8 Part 8'])
  })

  it('does not open the stack when the user only comes back to a tab of it', async () => {
    const store = newStore()
    const { start, started } = starter({ 7: 21 })

    await arrangeStack(store, REVIEW, stack([[7, null], [8, 8]]), false, start)

    expect(started).toEqual([])
    expect(labels(store)).toEqual(['demo#8 Part 8'])
  })

  it('keeps out of the stack a tab the user took out of its group, without its place', async () => {
    const store = newStore()
    await arrangeStack(store, REVIEW, stack([[7, 21], [8, 8], [9, 23]]), true, starter({}).start)
    store.assign(23, null)

    expect(labels(store)).toEqual(['1/3 demo#7 Part 7 *', '2/3 demo#8 Part 8 *', 'demo#9 Part 9'])

    await arrangeStack(store, REVIEW, stack([[7, 21], [8, 8], [9, 23]]), false, starter({}).start)

    expect(labels(store)).toEqual(['1/3 demo#7 Part 7 *', '2/3 demo#8 Part 8 *', 'demo#9 Part 9'])
  })

  it('remembers once that the user asked to open a review', () => {
    requestStackOpening(4)

    expect([takeStackOpening(4), takeStackOpening(4)]).toEqual([true, false])
  })
})

function Route({ reviewId, store }: { reviewId: number; store: TabStore }) {
  const review = { ...detail(reviewId, reviewId), pull_request: { number: reviewId, title: `Part ${String(reviewId)}`, state: 'OPEN' }, latest_revision: { head_sha: 'abc' } } as unknown as ReviewDetail
  useReviewTab(reviewId, review, false, store)
  return null
}

function Harness({ store }: { store: TabStore }) {
  const reviewId = reviewIdFromPath(usePathname())
  const tabs = useReviewTabs(reviewId, true, store)
  return (
    <>
      <ReviewTabs list={tabs.list} activeId={reviewId} onClose={tabs.close} onReopen={tabs.reopen} onDrop={tabs.drop} groups={tabs.groups} />
      {reviewId !== null && <Route key={reviewId} reviewId={reviewId} store={store} />}
    </>
  )
}

function shownTabs(): string[] {
  const bar = screen.getByRole('navigation', { name: 'Open reviews' })
  return Array.from(bar.querySelectorAll('li.review-tab > a'), (link) => `${link.textContent}${link.getAttribute('aria-current') ? ' (active)' : ''}`)
}

describe('stacked pull requests in tabs', () => {
  let stacks: Record<number, PullStack | null>
  const posted: string[] = []

  beforeEach(() => {
    stacks = {}
    posted.length = 0
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted.push(url)
      }
      const stackOf = /^\/api\/reviews\/(\d+)\/forge\/stack$/.exec(url)
      if (stackOf) {
        return Promise.resolve(Response.json(stacks[Number(stackOf[1])] ?? null))
      }
      const review = /^\/api\/reviews\/(\d+)$/.exec(url)
      if (review) {
        const id = Number(review[1])
        return Promise.resolve(Response.json(detail(id, id > 20 ? id - 20 : id)))
      }
      const started = /^\/api\/repos\/1\/pulls\/(\d+)\/review$/.exec(url)
      if (started) {
        const number = Number(started[1])
        return Promise.resolve(Response.json(detail(number + 20, number), { status: 201 }))
      }
      return Promise.resolve(Response.json({ changes: 0, new_commits: false, state: 'OPEN' }))
    }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    act(() => { navigate('/') })
  })

  function renderTabs() {
    const store = createTabStore(() => EMPTY_TABS, () => undefined)
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <Harness store={store} />
      </QueryClientProvider>,
    )
    return { store, client }
  }

  it('opens the whole stack as a named group around the pull request asked for, which stays active', async () => {
    stacks[8] = stack([[7, null], [8, 8], [9, null]])
    const { store } = renderTabs()

    act(() => { navigate(reviewPath(8)) })

    await waitFor(() => { expect(shownTabs()).toEqual(['1/3 demo#7 Part 7', '2/3 demo#8 Part 8 (active)', '3/3 demo#9 Part 9']) })
    expect(within(screen.getByRole('navigation', { name: 'Open reviews' })).getByRole('button', { name: 'Group Part 7, 3 tabs' })).toBeTruthy()
    expect(posted.filter((url) => url.includes('/pulls/'))).toEqual(['/api/repos/1/pulls/7/review', '/api/repos/1/pulls/9/review'])
    expect(store.list().groups).toHaveLength(1)
  })

  it('updates the places in the stack the next time the review is synced', async () => {
    stacks[8] = stack([[7, 27], [8, 8], [9, 29]])
    const { client } = renderTabs()
    act(() => { navigate(reviewPath(8)) })
    await waitFor(() => { expect(shownTabs()).toHaveLength(3) })

    stacks[8] = stack([[8, 8], [9, 29]])
    await act(() => applyGitHubSync(client, 8, { changes: 0, new_commits: false, state: 'OPEN' }))

    await waitFor(() => { expect(shownTabs()).toEqual(['demo#7 Part 7', '1/2 demo#8 Part 8 (active)', '2/2 demo#9 Part 9']) })
  })

  it('updates the stack in the background while none of its tabs is shown', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const known = stack([[7, 27], [8, 8], [9, 29]])
    stacks = { 8: known, 27: known, 29: known }
    renderTabs()
    act(() => { navigate(reviewPath(8)) })
    await waitFor(() => { expect(shownTabs()).toHaveLength(3) })
    act(() => { navigate('/') })

    const merged = stack([[8, 8], [9, 29]])
    stacks = { 8: merged, 27: null, 29: merged }
    await act(async () => { await vi.advanceTimersByTimeAsync(TAB_CHECK_TICK_MS) })

    await waitFor(() => { expect(shownTabs()).toEqual(['demo#7 Part 7', '1/2 demo#8 Part 8', '2/2 demo#9 Part 9']) })
    vi.useRealTimers()
  })

  it('leaves a pull request outside a stack as it is', async () => {
    stacks[8] = null
    const { store } = renderTabs()

    act(() => { navigate(reviewPath(8)) })

    await waitFor(() => { expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/reviews/8/forge/stack')).toBe(true) })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(shownTabs()).toEqual(['demo#8 Part 8 (active)'])
    expect(store.list().groups).toEqual([])
    expect(posted.filter((url) => url.includes('/pulls/'))).toEqual([])
  })
})
