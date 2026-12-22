import type { PullStack } from '../api/types'
import { freeColor, groupOf, moveInto, tabsIn, type TabGroup } from './tabGroups'
import { MAX_LABEL_LENGTH, type ReviewTab, type TabList } from './tabList'

export const MAX_STACK_NAME_LENGTH = 32

export interface StackMember {
  reviewId: number
  label: string
  position: number
}

export interface StackLayout {
  groupId: string
  name: string
  size: number
  members: StackMember[]
  pulls: number[]
  reveal: boolean
}

export function stackGroupId(repoId: number, stackNumber: number): string {
  return `stack-${String(repoId)}-${String(stackNumber)}`
}

export function stackGroupName(stack: PullStack): string {
  const title = stack.pulls.at(0)?.title.trim() || `Stack ${String(stack.number)}`
  return title.length > MAX_STACK_NAME_LENGTH ? `${title.slice(0, MAX_STACK_NAME_LENGTH - 3).trimEnd()}...` : title
}

function unstacked(tab: ReviewTab): ReviewTab {
  const copy = { ...tab }
  delete copy.stack
  delete copy.group
  return copy
}

function same(first: TabList, second: TabList): boolean {
  return JSON.stringify(first) === JSON.stringify(second)
}

function memberTab(list: TabList, member: StackMember, layout: StackLayout): ReviewTab {
  const known = list.tabs.find((tab) => tab.reviewId === member.reviewId) ?? list.closed.find((tab) => tab.reviewId === member.reviewId)
  const label = known?.label || member.label.trim().slice(0, MAX_LABEL_LENGTH)
  return { ...(known ?? { reviewId: member.reviewId }), label, group: layout.groupId, stack: { position: member.position, size: layout.size } }
}

function stackGroup(list: TabList, layout: StackLayout, group: TabGroup | undefined): TabGroup {
  if (!group) {
    return { id: layout.groupId, name: layout.name.slice(0, MAX_STACK_NAME_LENGTH), color: freeColor(list), collapsed: false, stackPulls: layout.pulls }
  }
  return { ...group, collapsed: layout.reveal ? false : group.collapsed, stackPulls: layout.pulls }
}

export function withStack(list: TabList, layout: StackLayout): TabList {
  const group = groupOf(list, layout.groupId)
  const memberIds = new Set(layout.members.map((member) => member.reviewId))
  const grouped = group ? tabsIn(list, group.id) : []
  const leaving = grouped.filter((tab) => tab.stack && !memberIds.has(tab.reviewId)).map(unstacked)
  const staying = grouped.filter((tab) => !tab.stack && !memberIds.has(tab.reviewId))
  const members = layout.members.map((member) => memberTab(list, member, layout))
  const placed = list.tabs.findIndex((tab) => tab.group === layout.groupId || memberIds.has(tab.reviewId))
  const groups = group ? list.groups.map((known) => (known === group ? stackGroup(list, layout, group) : known)) : [...list.groups, stackGroup(list, layout, undefined)]
  const next = moveInto({ ...list, groups }, [...leaving, ...members, ...staying], placed < 0 ? list.tabs.length : placed)
  return same(list, next) ? list : next
}

export function withoutStack(list: TabList, reviewId: number): TabList {
  const index = list.tabs.findIndex((tab) => tab.reviewId === reviewId)
  const tab = list.tabs.at(index)
  if (index < 0 || !tab?.stack) {
    return list
  }
  const groupStart = tab.group ? list.tabs.findIndex((open) => open.group === tab.group) : index
  return moveInto(list, [unstacked(tab)], groupStart)
}
