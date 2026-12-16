import { describe, expect, it } from 'vitest'

import { barItems, dropSlot, type Span } from './tabBar'
import { groupTitle, withGroupAt, withGroupChange, withGroupClosed, withNewGroup, withTabInGroup, withoutGroup, type TabGroup } from './tabGroups'
import { neighbourOf, parseTabList, steppedTab, withTab, withTabAt, withoutTab, type ReviewTab, type TabList } from './tabList'

function tab(reviewId: number, group?: string): ReviewTab {
  return group ? { reviewId, label: '', group } : { reviewId, label: '' }
}

function group(id: string, change: Partial<TabGroup> = {}): TabGroup {
  return { id, name: '', color: 'grey', collapsed: false, ...change }
}

function listOf(tabs: ReviewTab[], groups: TabGroup[]): TabList {
  return { tabs, closed: [], groups }
}

function layout(list: TabList): string {
  return list.tabs.map((open) => `${String(open.reviewId)}${open.group ?? ''}`).join(' ')
}

const list = listOf([tab(1), tab(2, 'a'), tab(3, 'a'), tab(4), tab(5, 'b')], [group('a'), group('b', { color: 'blue' })])

describe('tab groups', () => {
  it('starts a group in place with a free color, and after the group a tab comes from', () => {
    const started = withNewGroup(list, 4, 'c')

    expect(layout(started)).toBe('1 2a 3a 4c 5b')
    expect(started.groups.at(-1)).toEqual(group('c', { color: 'red' }))
    expect(layout(withNewGroup(list, 2, 'c'))).toBe('1 3a 2c 4 5b')
    expect(withNewGroup(list, 9, 'c')).toBe(list)
  })

  it('adds a tab at the end of a group, expanding it, and takes it out after the group', () => {
    const collapsed = withGroupChange(list, 'a', { collapsed: true })
    const added = withTabInGroup(collapsed, 5, 'a')

    expect(layout(added)).toBe('1 2a 3a 5a 4')
    expect(added.groups).toEqual([group('a')])
    expect(layout(withTabInGroup(list, 2, null))).toBe('1 3a 2 4 5b')
    expect(withTabInGroup(list, 1, null)).toBe(list)
    expect(withTabInGroup(list, 1, 'gone')).toBe(list)
  })

  it('drops a group with its last tab, and puts a reopened tab back in a group still there', () => {
    const closed = withoutTab(withoutTab(list, 5), 2)

    expect(closed.groups.map(({ id }) => id)).toEqual(['a'])
    expect(layout(withTab(closed, 2))).toBe('1 3a 2a 4')
    expect(layout(withTab(closed, 5))).toBe('1 3a 4 5')
  })

  it('expands the group of a review that is opened', () => {
    const collapsed = withGroupChange(list, 'a', { collapsed: true })

    expect(withTab(collapsed, 3).groups[0].collapsed).toBe(false)
    expect(withTab(collapsed, 4)).toBe(collapsed)
  })

  it('ungroups the tabs or closes them all', () => {
    expect(layout(withoutGroup(list, 'a'))).toBe('1 2 3 4 5b')

    const closed = withGroupClosed(list, 'a')
    expect(layout(closed)).toBe('1 4 5b')
    expect(closed.closed.map((open) => open.reviewId)).toEqual([2, 3])
    expect(closed.groups.map(({ id }) => id)).toEqual(['b'])
  })

  it('moves a tab into a group and out of it', () => {
    expect(layout(withTabAt(list, tab(1), { index: 2, group: 'a' }))).toBe('2a 1a 3a 4 5b')
    expect(layout(withTabAt(list, tab(3), { index: 3, group: null }))).toBe('1 2a 3 4 5b')
    expect(withTabAt(list, tab(3), { index: 3, group: 'a' })).toBe(list)
  })

  it('moves a whole group, and takes one from another window with the tabs it misses', () => {
    expect(layout(withGroupAt(list, group('a'), [tab(2), tab(3)], 5))).toBe('1 4 5b 2a 3a')
    expect(withGroupAt(list, group('a'), [tab(2), tab(3)], 3)).toBe(list)
    expect(layout(withGroupAt(list, group('a'), [tab(2), tab(7), tab(4)], 1))).toBe('1 2a 3a 7a 4a 5b')
    expect(layout(withGroupAt(list, group('z'), [tab(8, 'z'), tab(4)], 0))).toBe('8z 4z 1 2a 3a 5b')
  })

  it('skips the tabs of collapsed groups', () => {
    const collapsed = withGroupChange(list, 'a', { collapsed: true })

    expect(steppedTab(collapsed, 1, 1)).toBe(4)
    expect(neighbourOf(collapsed, 1)).toBe(4)
    expect(neighbourOf(list, 3, [2, 3])).toBe(4)
    expect(neighbourOf(listOf([tab(2, 'a')], [group('a')]), 2)).toBeNull()
  })

  it('names a group without a name after its tabs', () => {
    expect(groupTitle(list, group('a'))).toBe('Review 2 and 1 more')
    expect(groupTitle(list, group('b'))).toBe('Review 5')
    expect(groupTitle(list, group('a', { name: 'Checkout' }))).toBe('Checkout')
  })

  it('reads stored groups, keeping the tabs of a group together and dropping what does not fit', () => {
    const stored = parseTabList({
      tabs: [tab(1, 'a'), tab(2), tab(3, 'a'), tab(4, 'gone')],
      closed: [],
      groups: [{ id: 'a', name: 'Checkout', color: 'mauve', collapsed: 'yes' }, { id: 'a' }, { id: 'empty' }, { name: 'no id' }],
    })

    expect(layout(stored)).toBe('1a 3a 2 4')
    expect(stored.groups).toEqual([group('a', { name: 'Checkout' })])
  })
})

describe('places to drop on the bar', () => {
  const spans = (count: number): Span[] => Array.from({ length: count }, (_, index) => ({ left: index * 100, right: index * 100 + 100 }))
  const place = (from: TabList, x: number, wholeGroup = false) => {
    const items = barItems(from)
    return dropSlot(items, spans(items.length), x, wholeGroup)?.place
  }

  it('puts a tab in a group over its tabs and the right half of its label, and beside it elsewhere', () => {
    expect(place(list, 120)).toEqual({ index: 1, group: null })
    expect(place(list, 180)).toEqual({ index: 1, group: 'a' })
    expect(place(list, 380)).toEqual({ index: 3, group: 'a' })
    expect(place(list, 420)).toEqual({ index: 3, group: null })
    expect(place(list, 900)).toEqual({ index: 5, group: null })
    expect(place(listOf([], []), 10)).toBeUndefined()
  })

  it('never puts a tab in a collapsed group', () => {
    const collapsed = withGroupChange(list, 'a', { collapsed: true })

    expect(barItems(collapsed).map((item) => item.kind)).toEqual(['tab', 'group', 'tab', 'group', 'tab'])
    expect(place(collapsed, 180)).toEqual({ index: 3, group: null })
  })

  it('puts a whole group beside another one, never inside', () => {
    expect(place(list, 220, true)).toEqual({ index: 1, group: null })
    expect(place(list, 280, true)).toEqual({ index: 3, group: null })
    expect(place(list, 20, true)).toEqual({ index: 0, group: null })
  })
})
