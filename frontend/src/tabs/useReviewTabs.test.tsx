import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { navigate, reviewIdFromPath, reviewPath, usePathname } from '../navigation'
import { setDisplayMode } from '../test/matchMedia'
import { useTabbedDisplay } from './displayMode'
import { reviewIdOfKey } from './reviewCache'
import { ReviewLink } from './ReviewLink'
import { ReviewTabs } from './ReviewTabs'
import { TABS_KEY, createTabStore, type TabStore } from './tabStore'
import { WARM_TABS, useReviewTabs } from './useReviewTabs'

function Harness({ store }: { store: TabStore }) {
  const reviewId = reviewIdFromPath(usePathname())
  const inApp = !useTabbedDisplay()
  const tabs = useReviewTabs(reviewId, inApp, store)
  return (
    <>
      {inApp && <ReviewTabs list={tabs.list} activeId={reviewId} onClose={tabs.close} onReopen={tabs.reopen} />}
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

    expect(JSON.parse(localStorage.getItem(TABS_KEY) ?? 'null')).toEqual({ tabs: [{ reviewId: 5, label: 'demo#5 Fix' }], closed: [{ reviewId: 6, label: '' }] })
    expect(createTabStore().list()).toEqual(store.list())
  })

  it('remembers the view of open tabs only, in memory', () => {
    const store = createTabStore(() => ({ tabs: [], closed: [] }), () => undefined)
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
