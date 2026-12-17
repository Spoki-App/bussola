import { describe, expect, it } from 'vitest'

import { EMPTY_TABS, MAX_CLOSED_TABS, lastClosed, neighbourOf, parseTabList, steppedTab, touched, warmReviews, withLabel, withStatus, withTab, withTabAt, withoutMovedTabs, withoutTab, type ReviewTab, type TabList, type TabStatus } from './tabList'

function opened(...reviewIds: number[]): TabList {
  return reviewIds.reduce(withTab, EMPTY_TABS)
}

describe('tab list', () => {
  it('opens each review once, in the order opened', () => {
    const list = withTab(opened(3, 1), 3)

    expect(list.tabs.map((tab) => tab.reviewId)).toEqual([3, 1])
  })

  it('remembers closed tabs, most recent first, and reopens them with their label', () => {
    const closed = withoutTab(withoutTab(withLabel(opened(1, 2, 3), 2, 'demo#2 Fix'), 2), 3)

    expect(closed.tabs.map((tab) => tab.reviewId)).toEqual([1])
    expect(lastClosed(closed)).toEqual({ reviewId: 3, label: '' })

    const reopened = withTab(withoutTab(closed, 3), 2)

    expect(reopened.tabs).toEqual([{ reviewId: 1, label: '' }, { reviewId: 2, label: 'demo#2 Fix' }])
    expect(reopened.closed.map((tab) => tab.reviewId)).toEqual([3])
  })

  it('keeps a bounded number of closed tabs', () => {
    const ids = Array.from({ length: MAX_CLOSED_TABS + 5 }, (_, index) => index + 1)
    const list = ids.reduce(withoutTab, opened(...ids))

    expect(list.closed).toHaveLength(MAX_CLOSED_TABS)
    expect(lastClosed(list)?.reviewId).toBe(ids.at(-1))
  })

  it('leaves the list unchanged when nothing changes', () => {
    const list = withLabel(opened(1), 1, 'demo')

    expect(withTab(list, 1)).toBe(list)
    expect(withoutTab(list, 9)).toBe(list)
    expect(withLabel(list, 1, 'demo')).toBe(list)
    expect(withLabel(list, 9, 'other')).toBe(list)
  })

  it('moves to the tab on the right of a closed one, else to the left', () => {
    const list = opened(1, 2, 3)

    expect(neighbourOf(list, 2)).toBe(3)
    expect(neighbourOf(list, 3)).toBe(2)
    expect(neighbourOf(opened(1), 1)).toBeNull()
    expect(neighbourOf(list, 9)).toBeNull()
  })

  it('steps to the previous or next tab, wrapping around, and from home to the first or last', () => {
    const list = opened(1, 2, 3)

    expect(steppedTab(list, 3, 1)).toBe(1)
    expect(steppedTab(list, 1, -1)).toBe(3)
    expect(steppedTab(list, 2, 1)).toBe(3)
    expect(steppedTab(list, null, 1)).toBe(1)
    expect(steppedTab(list, null, -1)).toBe(3)
    expect(steppedTab(EMPTY_TABS, null, 1)).toBeNull()
  })

  it('reads only well formed tabs from storage', () => {
    const list = parseTabList({
      tabs: [{ reviewId: 4, label: 'demo#4' }, { reviewId: 4 }, { reviewId: -1 }, { reviewId: '5' }, null, { reviewId: 6, label: 7 }],
      closed: [{ reviewId: 6 }, { reviewId: 8, label: 'old' }],
    })

    expect(list).toEqual({ tabs: [{ reviewId: 4, label: 'demo#4' }, { reviewId: 6, label: '' }], closed: [{ reviewId: 8, label: 'old' }], groups: [] })
    expect(parseTabList('nonsense')).toEqual(EMPTY_TABS)
    expect(parseTabList({ tabs: 'nope' })).toEqual(EMPTY_TABS)
  })
})

describe('warm reviews', () => {
  it('keeps the active review and the most recently used open tabs', () => {
    const recent = [5, 4, 3, 2, 1].reduceRight<number[]>((ids, id) => touched(ids, id), [])

    expect(recent).toEqual([5, 4, 3, 2, 1])
    expect(warmReviews(recent, new Set([1, 2, 3, 4, 5]), 5, 2)).toEqual(new Set([5, 4, 3]))
    expect(warmReviews(recent, new Set([1, 2, 5]), 5, 2)).toEqual(new Set([5, 2, 1]))
  })

  it('keeps only recently used open tabs when no review is shown', () => {
    expect(warmReviews([3, 2, 1], new Set([1, 2, 3]), null, 2)).toEqual(new Set([3, 2]))
    expect(warmReviews([3, 2, 1], new Set(), null, 2)).toEqual(new Set())
  })
})

function tab(reviewId: number): ReviewTab {
  return { reviewId, label: '' }
}

function at(index: number) {
  return { index, group: null }
}

describe('moving tabs', () => {
  const list = { tabs: [tab(1), tab(2), tab(3)], closed: [tab(5)], groups: [] }

  it('puts a tab from elsewhere at the given place, taking it off the closed ones', () => {
    expect(withTabAt(list, { reviewId: 4, label: 'demo#4' }, at(1)).tabs.map((open) => open.reviewId)).toEqual([1, 4, 2, 3])
    expect(withTabAt(list, tab(5), at(9))).toEqual({ tabs: [tab(1), tab(2), tab(3), tab(5)], closed: [], groups: [] })
  })

  it('moves an open tab forwards and backwards, and leaves the list alone when it stays put', () => {
    expect(withTabAt(list, tab(1), at(3)).tabs.map((open) => open.reviewId)).toEqual([2, 3, 1])
    expect(withTabAt(list, tab(3), at(0)).tabs.map((open) => open.reviewId)).toEqual([3, 1, 2])
    expect(withTabAt(list, tab(2), at(1))).toBe(list)
    expect(withTabAt(list, tab(2), at(2))).toBe(list)
  })

  it('takes away a tab that moved, without listing it as closed', () => {
    expect(withoutMovedTabs(list, [2])).toEqual({ tabs: [tab(1), tab(3)], closed: [tab(5)], groups: [] })
    expect(withoutMovedTabs(list, [7])).toBe(list)
  })
})

const STATUS: TabStatus = {
  counts: { new: 1, changed: 2, partial: 0, removed: 0, approved: 3, approved_moved: 0 },
  approved: 3,
  total: 6,
  openThreads: 2,
  toSend: 1,
  newCommits: false,
  pullRequest: true,
  pullState: 'open',
  approval: null,
}

describe('tab status', () => {
  it('keeps the last known status of an open tab, and changes nothing when it is the same', () => {
    const list = opened(1, 2)
    const known = withStatus(list, 2, STATUS)

    expect(known.tabs[1]).toEqual({ reviewId: 2, label: '', status: STATUS })
    expect(withStatus(known, 2, { ...STATUS, counts: { ...STATUS.counts } })).toBe(known)
    expect(withStatus(known, 2, { ...STATUS, openThreads: 0 }).tabs[1].status?.openThreads).toBe(0)
    expect(withStatus(list, 7, STATUS)).toBe(list)
  })

  it('reads a stored status back and drops one that is not valid', () => {
    expect(parseTabList({ tabs: [{ reviewId: 2, label: 'x', status: STATUS }] }).tabs).toEqual([{ reviewId: 2, label: 'x', status: STATUS }])
    expect(parseTabList({ tabs: [{ reviewId: 2, label: 'x', status: { ...STATUS, toSend: -1 } }] }).tabs).toEqual([{ reviewId: 2, label: 'x' }])
    expect(parseTabList({ tabs: [{ reviewId: 2, label: 'x', status: { ...STATUS, counts: { new: 1 } } }] }).tabs).toEqual([{ reviewId: 2, label: 'x' }])
  })

  it('tells a merged or closed pull request apart, and changes the tab when it is merged or closed', () => {
    const known = withStatus(opened(1), 1, STATUS)
    const merged = withStatus(known, 1, { ...STATUS, pullState: 'merged' })

    expect(merged).not.toBe(known)
    expect(merged.tabs[0].status?.pullState).toBe('merged')
    expect(withStatus(merged, 1, { ...STATUS, pullState: 'merged' })).toBe(merged)
    expect(withStatus(merged, 1, { ...STATUS, pullState: 'closed' }).tabs[0].status?.pullState).toBe('closed')
  })

  it('reads the state of the pull request back from storage', () => {
    const stored = (status: object) => parseTabList({ tabs: [{ reviewId: 2, label: 'x', status }] }).tabs[0].status

    expect(stored({ ...STATUS, pullState: 'merged' })?.pullState).toBe('merged')
    expect(stored({ ...STATUS, pullState: 'closed' })?.pullState).toBe('closed')
  })

  it('reads a status stored before the state of the pull request was kept as an open one', () => {
    const older = Object.fromEntries(Object.entries(STATUS).filter(([key]) => key !== 'pullState'))

    expect(parseTabList({ tabs: [{ reviewId: 2, label: 'x', status: older }] }).tabs).toEqual([{ reviewId: 2, label: 'x', status: STATUS }])
  })

  it('reads an unknown state, or one stored without a pull request, as open', () => {
    const stored = (status: object) => parseTabList({ tabs: [{ reviewId: 2, label: 'x', status }] }).tabs[0].status?.pullState

    expect(stored({ ...STATUS, pullState: 'MERGED' })).toBe('open')
    expect(stored({ ...STATUS, pullState: 'all' })).toBe('open')
    expect(stored({ ...STATUS, pullState: 7 })).toBe('open')
    expect(stored({ ...STATUS, pullRequest: false, pullState: 'merged' })).toBe('open')
  })

  it('keeps the approval of a pull request, and reads an unknown one as none', () => {
    const stored = (approval: unknown) => parseTabList({ tabs: [{ reviewId: 2, label: 'x', status: { ...STATUS, approval } }] }).tabs[0].status?.approval

    expect([stored('approved'), stored('changes_requested'), stored('APPROVED'), stored('toString'), stored(undefined)]).toEqual(['approved', 'changes_requested', null, null, null])
    expect(withStatus(withStatus(opened(1), 1, STATUS), 1, { ...STATUS, approval: 'approved' }).tabs[0].status?.approval).toBe('approved')
  })
})
