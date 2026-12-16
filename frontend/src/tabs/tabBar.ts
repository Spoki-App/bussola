import { groupOf, tabsIn, type TabGroup, type TabPlace } from './tabGroups'
import type { ReviewTab, TabList } from './tabList'

export interface TabItem {
  kind: 'tab'
  tab: ReviewTab
  index: number
  group?: TabGroup
}

export interface GroupItem {
  kind: 'group'
  group: TabGroup
  index: number
  count: number
}

export type BarItem = TabItem | GroupItem

export interface Span {
  left: number
  right: number
}

export interface DropSlot {
  item: number
  side: 'before' | 'after'
  place: TabPlace
}

export function barItems(list: TabList): BarItem[] {
  return list.tabs.flatMap((tab, index): BarItem[] => {
    const group = groupOf(list, tab.group)
    if (!group) {
      return [{ kind: 'tab', tab, index }]
    }
    const label: BarItem[] = index === 0 || list.tabs[index - 1].group !== group.id ? [{ kind: 'group', group, index, count: tabsIn(list, group.id).length }] : []
    return group.collapsed ? label : [...label, { kind: 'tab', tab, index, group }]
  })
}

function besideGroup(items: readonly BarItem[], spans: readonly Span[], group: TabGroup, x: number): DropSlot {
  const first = items.findIndex((item) => item.group === group)
  const last = items.findLastIndex((item) => item.group === group)
  const start = items[first].index
  const end = items.reduce((count, item) => (item.kind === 'group' && item.group === group ? start + item.count : count), start)
  return x < (spans[first].left + spans[last].right) / 2
    ? { item: first, side: 'before', place: { index: start, group: null } }
    : { item: last, side: 'after', place: { index: end, group: null } }
}

export function dropSlot(items: readonly BarItem[], spans: readonly Span[], x: number, wholeGroup: boolean): DropSlot | null {
  const last = items.length - 1
  if (last < 0) {
    return null
  }
  const over = spans.findIndex((span) => x < span.right)
  if (over < 0) {
    const item = items[last]
    return { item: last, side: 'after', place: { index: item.index + (item.kind === 'group' ? item.count : 1), group: null } }
  }
  const item = items[over]
  if (wholeGroup && item.group) {
    return besideGroup(items, spans, item.group, x)
  }
  const before = x < (spans[over].left + spans[over].right) / 2
  const side = before ? 'before' : 'after'
  if (item.kind === 'tab') {
    return { item: over, side, place: { index: before ? item.index : item.index + 1, group: item.group?.id ?? null } }
  }
  if (before || item.group.collapsed) {
    return { item: over, side, place: { index: before ? item.index : item.index + item.count, group: null } }
  }
  return { item: over, side, place: { index: item.index, group: item.group.id } }
}
