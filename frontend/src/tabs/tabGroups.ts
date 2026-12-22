import { isRecord } from '../settings/storage'
import { MAX_CLOSED_TABS, tabLabel, type ReviewTab, type TabList } from './tabList'

export const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'] as const
export type GroupColor = (typeof GROUP_COLORS)[number]

export interface TabGroup {
  id: string
  name: string
  color: GroupColor
  collapsed: boolean
  stackPulls?: number[]
}

export type GroupChange = Partial<Omit<TabGroup, 'id' | 'stackPulls'>>

export interface TabPlace {
  index: number
  group: string | null
}

export const MAX_GROUP_NAME_LENGTH = 60
const MAX_GROUP_ID_LENGTH = 64
const MAX_STACK_PULLS = 100

export function groupOf(list: TabList, groupId: string | null | undefined): TabGroup | undefined {
  return groupId ? list.groups.find((group) => group.id === groupId) : undefined
}

export function tabsIn(list: TabList, groupId: string): ReviewTab[] {
  return list.tabs.filter((tab) => tab.group === groupId)
}

export function groupTitle(list: TabList, group: TabGroup): string {
  if (group.name) {
    return group.name
  }
  const [first, ...others] = tabsIn(list, group.id)
  return others.length > 0 ? `${tabLabel(first)} and ${String(others.length)} more` : tabLabel(first)
}

export function visibleTabs(list: TabList): ReviewTab[] {
  return list.tabs.filter((tab) => !groupOf(list, tab.group)?.collapsed)
}

export function inGroup(tab: ReviewTab, groupId: string | null): ReviewTab {
  const moved = { ...tab, group: groupId ?? undefined }
  if ((tab.group ?? null) !== groupId) {
    delete moved.stack
  }
  return moved
}

export function arranged(list: TabList): TabList {
  const known = new Set(list.groups.map((group) => group.id))
  const placed = new Set<string>()
  const tabs = list.tabs.flatMap((tab) => {
    if (!tab.group) {
      return [tab]
    }
    if (!known.has(tab.group)) {
      return [inGroup(tab, null)]
    }
    if (placed.has(tab.group)) {
      return []
    }
    placed.add(tab.group)
    return tabsIn(list, tab.group)
  })
  return { ...list, tabs, groups: list.groups.filter((group) => placed.has(group.id)) }
}

function endOf(list: TabList, groupId: string): number {
  return list.tabs.findLastIndex((tab) => tab.group === groupId) + 1
}

export function moveInto(list: TabList, moving: ReviewTab[], index: number): TabList {
  const ids = new Set(moving.map((tab) => tab.reviewId))
  const before = list.tabs.slice(0, Math.max(0, index)).filter((tab) => !ids.has(tab.reviewId))
  const after = list.tabs.slice(Math.max(0, index)).filter((tab) => !ids.has(tab.reviewId))
  return arranged({ ...list, tabs: [...before, ...moving, ...after], closed: list.closed.filter((tab) => !ids.has(tab.reviewId)) })
}

export function freeColor(list: TabList): GroupColor {
  return GROUP_COLORS.find((color) => !list.groups.some((group) => group.color === color)) ?? GROUP_COLORS[list.groups.length % GROUP_COLORS.length]
}

export function withNewGroup(list: TabList, reviewId: number, groupId: string): TabList {
  const index = list.tabs.findIndex((tab) => tab.reviewId === reviewId)
  if (index < 0) {
    return list
  }
  const tab = list.tabs[index]
  const groups = [...list.groups, { id: groupId, name: '', color: freeColor(list), collapsed: false }]
  return moveInto({ ...list, groups }, [inGroup(tab, groupId)], tab.group ? endOf(list, tab.group) : index)
}

export function withTabInGroup(list: TabList, reviewId: number, groupId: string | null): TabList {
  const tab = list.tabs.find((open) => open.reviewId === reviewId)
  const target = groupId ?? tab?.group
  if (!tab || !target || (tab.group ?? null) === groupId || !groupOf(list, target)) {
    return list
  }
  return withGroupChange(moveInto(list, [inGroup(tab, groupId)], endOf(list, target)), groupId, { collapsed: false })
}

export function withGroupChange(list: TabList, groupId: string | null, change: GroupChange): TabList {
  const group = groupOf(list, groupId)
  if (!group) {
    return list
  }
  const next = { ...group, ...change, name: (change.name ?? group.name).slice(0, MAX_GROUP_NAME_LENGTH) }
  if (next.name === group.name && next.color === group.color && next.collapsed === group.collapsed) {
    return list
  }
  return { ...list, groups: list.groups.map((known) => (known === group ? next : known)) }
}

export function withoutGroup(list: TabList, groupId: string): TabList {
  return groupOf(list, groupId) ? arranged({ ...list, groups: list.groups.filter((group) => group.id !== groupId) }) : list
}

export function withGroupClosed(list: TabList, groupId: string): TabList {
  const closing = tabsIn(list, groupId)
  if (closing.length === 0) {
    return list
  }
  const tabs = list.tabs.filter((tab) => tab.group !== groupId)
  return arranged({ ...list, tabs, closed: [...closing, ...list.closed].slice(0, MAX_CLOSED_TABS) })
}

export function withGroupAt(list: TabList, group: TabGroup, tabs: readonly ReviewTab[], index: number): TabList {
  const known = tabsIn(list, group.id)
  const added = tabs.filter((tab) => !known.some((open) => open.reviewId === tab.reviewId))
  if (known.length > 0 && added.length === 0 && index >= list.tabs.indexOf(known[0]) && index <= endOf(list, group.id)) {
    return list
  }
  const moving = [...known, ...added.map((tab) => inGroup(list.tabs.find((open) => open.reviewId === tab.reviewId) ?? tab, group.id))]
  return moveInto(known.length > 0 ? list : { ...list, groups: [...list.groups, group] }, moving, index)
}

export function parseGroup(value: unknown): TabGroup | null {
  if (!isRecord(value) || typeof value.id !== 'string' || value.id === '' || value.id.length > MAX_GROUP_ID_LENGTH) {
    return null
  }
  const color = GROUP_COLORS.find((known) => known === value.color) ?? GROUP_COLORS[0]
  const stackPulls = parsePullNumbers(value.stackPulls)
  return { id: value.id, name: typeof value.name === 'string' ? value.name.slice(0, MAX_GROUP_NAME_LENGTH) : '', color, collapsed: value.collapsed === true, ...(stackPulls && { stackPulls }) }
}

function parsePullNumbers(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  return value.filter((item): item is number => typeof item === 'number' && Number.isSafeInteger(item) && item > 0).slice(0, MAX_STACK_PULLS)
}

export function parseGroups(value: unknown): TabGroup[] {
  const seen = new Set<string>()
  return (Array.isArray(value) ? value : []).flatMap((item) => {
    const group = parseGroup(item)
    if (!group || seen.has(group.id)) {
      return []
    }
    seen.add(group.id)
    return [group]
  })
}
