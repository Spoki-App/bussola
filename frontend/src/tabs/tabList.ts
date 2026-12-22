import type { PullApproval, UnitState } from '../api/types'
import { STATE_ORDER } from '../review/logic'
import { isPullApproval } from '../review/pullApproval'
import { isReviewStatus, type ReviewStatus } from '../review/reviewFilter'
import { isRecord } from '../settings/storage'
import { arranged, groupOf, inGroup, moveInto, parseGroups, visibleTabs, withGroupChange, type TabGroup, type TabPlace } from './tabGroups'

export interface TabStatus {
  counts: Record<UnitState, number>
  approved: number
  total: number
  openThreads: number
  toSend: number
  newCommits: boolean
  pullRequest: boolean
  pullState: ReviewStatus
  approval: PullApproval | null
}

export interface StackPlace {
  position: number
  size: number
}

export interface ReviewTab {
  reviewId: number
  label: string
  status?: TabStatus
  group?: string
  stack?: StackPlace
}

export interface TabList {
  tabs: ReviewTab[]
  closed: ReviewTab[]
  groups: TabGroup[]
}

export const EMPTY_TABS: TabList = { tabs: [], closed: [], groups: [] }

export const MAX_CLOSED_TABS = 10
export const MAX_LABEL_LENGTH = 120

export function tabLabel(tab: ReviewTab): string {
  const label = tab.label || `Review ${String(tab.reviewId)}`
  return tab.stack ? `${String(tab.stack.position)}/${String(tab.stack.size)} ${label}` : label
}

export function hasTab(list: TabList, reviewId: number): boolean {
  return list.tabs.some((tab) => tab.reviewId === reviewId)
}

export function withTab(list: TabList, reviewId: number): TabList {
  const open = list.tabs.find((tab) => tab.reviewId === reviewId)
  const tab = open ?? list.closed.find((closed) => closed.reviewId === reviewId) ?? { reviewId, label: '' }
  return withGroupChange(open ? list : moveInto(list, [tab], list.tabs.length), tab.group ?? null, { collapsed: false })
}

export function withoutTab(list: TabList, reviewId: number): TabList {
  const closing = list.tabs.find((tab) => tab.reviewId === reviewId)
  if (!closing) {
    return list
  }
  return arranged({
    ...list,
    tabs: list.tabs.filter((tab) => tab !== closing),
    closed: [closing, ...list.closed.filter((tab) => tab.reviewId !== reviewId)].slice(0, MAX_CLOSED_TABS),
  })
}

export function withTabAt(list: TabList, tab: ReviewTab, { index, group }: TabPlace): TabList {
  const from = list.tabs.findIndex((open) => open.reviewId === tab.reviewId)
  const known = from >= 0 ? list.tabs[from] : undefined
  const target = groupOf(list, group)?.id ?? null
  if (known && (from === index || from === index - 1) && (known.group ?? null) === target) {
    return list
  }
  return moveInto(list, [inGroup(known ?? { ...tab, label: tab.label.slice(0, MAX_LABEL_LENGTH) }, target)], index)
}

export function withoutMovedTabs(list: TabList, reviewIds: readonly number[]): TabList {
  return reviewIds.some((reviewId) => hasTab(list, reviewId)) ? arranged({ ...list, tabs: list.tabs.filter((tab) => !reviewIds.includes(tab.reviewId)) }) : list
}

export function withLabel(list: TabList, reviewId: number, label: string): TabList {
  const short = label.trim().slice(0, MAX_LABEL_LENGTH)
  if (!list.tabs.some((tab) => tab.reviewId === reviewId && tab.label !== short)) {
    return list
  }
  return { ...list, tabs: list.tabs.map((tab) => (tab.reviewId === reviewId ? { ...tab, label: short } : tab)) }
}

function sameStatus(first: TabStatus | undefined, second: TabStatus): boolean {
  return (
    first !== undefined &&
    first.approved === second.approved &&
    first.total === second.total &&
    first.openThreads === second.openThreads &&
    first.toSend === second.toSend &&
    first.newCommits === second.newCommits &&
    first.pullRequest === second.pullRequest &&
    first.pullState === second.pullState &&
    first.approval === second.approval &&
    STATE_ORDER.every((state) => first.counts[state] === second.counts[state])
  )
}

export function withStatus(list: TabList, reviewId: number, status: TabStatus): TabList {
  if (!list.tabs.some((tab) => tab.reviewId === reviewId && !sameStatus(tab.status, status))) {
    return list
  }
  return { ...list, tabs: list.tabs.map((tab) => (tab.reviewId === reviewId ? { ...tab, status } : tab)) }
}

export function lastClosed(list: TabList): ReviewTab | undefined {
  return list.closed.at(0)
}

export function neighbourOf(list: TabList, reviewId: number, leaving: readonly number[] = [reviewId]): number | null {
  const index = list.tabs.findIndex((tab) => tab.reviewId === reviewId)
  if (index < 0) {
    return null
  }
  const staying = new Set(visibleTabs(list).filter((tab) => !leaving.includes(tab.reviewId)))
  const near = list.tabs.slice(index + 1).find((tab) => staying.has(tab)) ?? list.tabs.slice(0, index).findLast((tab) => staying.has(tab))
  return near?.reviewId ?? null
}

export function steppedTab(list: TabList, activeId: number | null, step: 1 | -1): number | null {
  const tabs = visibleTabs(list)
  const count = tabs.length
  if (count === 0) {
    return null
  }
  const index = tabs.findIndex((tab) => tab.reviewId === activeId)
  const next = index < 0 ? (step > 0 ? 0 : count - 1) : (index + step + count) % count
  return tabs[next].reviewId
}

export function touched(recent: readonly number[], reviewId: number): number[] {
  return recent[0] === reviewId ? [...recent] : [reviewId, ...recent.filter((id) => id !== reviewId)]
}

export function warmReviews(recent: readonly number[], open: ReadonlySet<number>, active: number | null, warm: number): Set<number> {
  const kept = new Set<number>(active === null ? [] : [active])
  for (const reviewId of recent) {
    if (kept.size >= warm + (active === null ? 0 : 1)) {
      break
    }
    if (open.has(reviewId)) {
      kept.add(reviewId)
    }
  }
  return kept
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseStatus(value: unknown): TabStatus | undefined {
  if (!isRecord(value) || !isRecord(value.counts)) {
    return undefined
  }
  const { counts } = value
  if (!STATE_ORDER.every((state) => isCount(counts[state])) || !isCount(value.approved) || !isCount(value.total) || !isCount(value.openThreads) || !isCount(value.toSend) || typeof value.newCommits !== 'boolean' || typeof value.pullRequest !== 'boolean') {
    return undefined
  }
  return {
    counts: Object.fromEntries(STATE_ORDER.map((state) => [state, counts[state]])) as Record<UnitState, number>,
    approved: value.approved,
    total: value.total,
    openThreads: value.openThreads,
    toSend: value.toSend,
    newCommits: value.newCommits,
    pullRequest: value.pullRequest,
    pullState: value.pullRequest && isReviewStatus(value.pullState) ? value.pullState : 'open',
    approval: isPullApproval(value.approval) ? value.approval : null,
  }
}

function parseStackPlace(value: unknown): StackPlace | undefined {
  if (!isRecord(value) || !isCount(value.position) || !isCount(value.size) || value.position < 1 || value.position > value.size) {
    return undefined
  }
  return { position: value.position, size: value.size }
}

export function parseTab(value: unknown): ReviewTab | null {
  if (!isRecord(value) || typeof value.reviewId !== 'number' || !Number.isSafeInteger(value.reviewId) || value.reviewId <= 0) {
    return null
  }
  const label = typeof value.label === 'string' ? value.label.slice(0, MAX_LABEL_LENGTH) : ''
  const status = parseStatus(value.status)
  const group = typeof value.group === 'string' && value.group !== '' ? value.group : undefined
  const stack = parseStackPlace(value.stack)
  return { reviewId: value.reviewId, label, ...(status && { status }), ...(group && { group }), ...(stack && { stack }) }
}

export function parseTabs(value: unknown): ReviewTab[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<number>()
  return value.flatMap((item) => {
    const tab = parseTab(item)
    if (!tab || seen.has(tab.reviewId)) {
      return []
    }
    seen.add(tab.reviewId)
    return [tab]
  })
}

export function parseTabList(value: unknown): TabList {
  if (!isRecord(value)) {
    return EMPTY_TABS
  }
  const tabs = parseTabs(value.tabs)
  const open = new Set(tabs.map((tab) => tab.reviewId))
  const closed = parseTabs(value.closed).filter((tab) => !open.has(tab.reviewId)).slice(0, MAX_CLOSED_TABS)
  return arranged({ tabs, closed, groups: parseGroups(value.groups) })
}
