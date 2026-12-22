import { describe, expect, it } from 'vitest'

import type { PullStack } from '../api/types'
import { stackGroupId, stackGroupName, withStack, withoutStack, type StackLayout } from './stackTabs'
import { parseTabList, tabLabel, type ReviewTab, type TabList } from './tabList'

const GROUP = stackGroupId(1, 3)

function layout(members: [number, number][], size = members.length, extra: Partial<StackLayout> = {}): StackLayout {
  return {
    groupId: GROUP,
    name: 'feat: parser',
    size,
    members: members.map(([reviewId, position]) => ({ reviewId, label: `demo#${String(reviewId)} Part ${String(reviewId)}`, position })),
    pulls: members.map(([reviewId]) => reviewId + 100),
    reveal: true,
    ...extra,
  }
}

function labels(list: TabList): string[] {
  return list.tabs.map((tab) => `${tabLabel(tab)}${tab.group ? ` [${tab.group}]` : ''}`)
}

function tab(reviewId: number, extra: Partial<ReviewTab> = {}): ReviewTab {
  return { reviewId, label: `Review label ${String(reviewId)}`, ...extra }
}

describe('stack tabs', () => {
  it('opens the stack from the bottom in one group, each tab starting with its place in the stack', () => {
    const list: TabList = { tabs: [tab(1), tab(12)], closed: [], groups: [] }

    const next = withStack(list, layout([[11, 1], [12, 2], [13, 3]]))

    expect(labels(next)).toEqual([
      'Review label 1',
      `1/3 demo#11 Part 11 [${GROUP}]`,
      `2/3 Review label 12 [${GROUP}]`,
      `3/3 demo#13 Part 13 [${GROUP}]`,
    ])
    expect(next.groups).toEqual([{ id: GROUP, name: 'feat: parser', color: 'grey', collapsed: false, stackPulls: [111, 112, 113] }])
  })

  it('moves tabs already open into the group in stack order instead of opening them again', () => {
    const list: TabList = { tabs: [tab(13), tab(1), tab(12)], closed: [tab(11)], groups: [{ id: 'other', name: '', color: 'grey', collapsed: false }] }

    const next = withStack(list, layout([[11, 1], [12, 2], [13, 3]]))

    expect(next.tabs.map((open) => open.reviewId)).toEqual([11, 12, 13, 1])
    expect(next.closed).toEqual([])
    expect(next.groups.map((group) => [group.id, group.color])).toEqual([[GROUP, 'blue']])
  })

  it('changes nothing when the stack is already laid out, so a second group never appears', () => {
    const once = withStack({ tabs: [tab(12)], closed: [], groups: [] }, layout([[11, 1], [12, 2]]))

    expect(withStack(once, layout([[11, 1], [12, 2]], 2, { reveal: false }))).toBe(once)
    expect(withStack(once, layout([[11, 1], [12, 2]], 2, { name: 'renamed' }))).toBe(once)
  })

  it('keeps a name the user gave the group and its color', () => {
    const once = withStack({ tabs: [tab(12)], closed: [], groups: [] }, layout([[11, 1], [12, 2]]))
    const renamed = { ...once, groups: [{ ...once.groups[0], name: 'mine', color: 'green' as const }] }

    expect(withStack(renamed, layout([[11, 1], [12, 2], [13, 3]], 3, { name: 'other' })).groups[0]).toMatchObject({ name: 'mine', color: 'green' })
  })

  it('follows a stack that changed: a merged pull request leaves the group, a new one joins, the count is updated', () => {
    const once = withStack({ tabs: [tab(1), tab(11)], closed: [], groups: [] }, layout([[11, 1], [12, 2], [13, 3]]))

    const next = withStack(once, layout([[12, 1], [13, 2], [14, 3]]))

    expect(labels(next)).toEqual([
      'Review label 1',
      'Review label 11',
      `1/3 demo#12 Part 12 [${GROUP}]`,
      `2/3 demo#13 Part 13 [${GROUP}]`,
      `3/3 demo#14 Part 14 [${GROUP}]`,
    ])
  })

  it('leaves in the group the tabs the user added to it', () => {
    const once = withStack({ tabs: [tab(11)], closed: [], groups: [] }, layout([[11, 1], [12, 2]]))
    const added = { ...once, tabs: [...once.tabs, tab(5, { group: GROUP })] }

    expect(withStack(added, layout([[12, 1]])).tabs.map((open) => [open.reviewId, open.group ?? null])).toEqual([
      [11, null],
      [12, GROUP],
      [5, GROUP],
    ])
  })

  it('keeps the place of a stacked pull request whose tab was closed', () => {
    const once = withStack({ tabs: [tab(11)], closed: [], groups: [] }, layout([[11, 1], [12, 2], [13, 3]]))
    const closed = { ...once, tabs: once.tabs.filter((open) => open.reviewId !== 12) }

    expect(labels(withStack(closed, layout([[11, 1], [13, 3]], 3, { reveal: false })))).toEqual([`1/3 Review label 11 [${GROUP}]`, `3/3 demo#13 Part 13 [${GROUP}]`])
  })

  it('takes a tab out of its stack when its pull request is no longer in one', () => {
    const once = withStack({ tabs: [tab(1), tab(11)], closed: [], groups: [] }, layout([[11, 1], [12, 2]]))

    const next = withoutStack(once, 12)

    expect(labels(next)).toEqual(['Review label 1', 'demo#12 Part 12', `1/2 Review label 11 [${GROUP}]`])
    expect(withoutStack(next, 12)).toBe(next)
  })

  it('remembers the stack place and the stack pull requests across reloads', () => {
    const once = withStack({ tabs: [tab(11)], closed: [], groups: [] }, layout([[11, 1], [12, 2]]))

    expect(parseTabList(JSON.parse(JSON.stringify(once)))).toEqual(once)
    expect(parseTabList({ tabs: [{ reviewId: 1, label: 'x', stack: { position: 3, size: 2 } }] }).tabs).toEqual([{ reviewId: 1, label: 'x' }])
  })

  it('names the group after the bottom pull request, kept short', () => {
    const stack = (title: string): PullStack => ({ number: 3, repository: 'demo/demo', pulls: [{ number: 7, title, url: '', position: 1, review_id: null }] })

    expect(stackGroupName(stack('feat: parser'))).toBe('feat: parser')
    expect(stackGroupName(stack('feat: a parser for every configuration file format'))).toBe('feat: a parser for every conf...')
    expect(stackGroupName(stack(' '))).toBe('Stack 3')
  })
})
