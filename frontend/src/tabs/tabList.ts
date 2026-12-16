import { isRecord } from '../settings/storage'

export interface ReviewTab {
  reviewId: number
  label: string
}

export interface TabList {
  tabs: ReviewTab[]
  closed: ReviewTab[]
}

export const EMPTY_TABS: TabList = { tabs: [], closed: [] }

export const MAX_CLOSED_TABS = 10
export const MAX_LABEL_LENGTH = 120

export function hasTab(list: TabList, reviewId: number): boolean {
  return list.tabs.some((tab) => tab.reviewId === reviewId)
}

export function withTab(list: TabList, reviewId: number): TabList {
  if (hasTab(list, reviewId)) {
    return list
  }
  const reopened = list.closed.find((tab) => tab.reviewId === reviewId)
  return {
    tabs: [...list.tabs, reopened ?? { reviewId, label: '' }],
    closed: list.closed.filter((tab) => tab.reviewId !== reviewId),
  }
}

export function withoutTab(list: TabList, reviewId: number): TabList {
  const closing = list.tabs.find((tab) => tab.reviewId === reviewId)
  if (!closing) {
    return list
  }
  return {
    tabs: list.tabs.filter((tab) => tab !== closing),
    closed: [closing, ...list.closed.filter((tab) => tab.reviewId !== reviewId)].slice(0, MAX_CLOSED_TABS),
  }
}

export function withTabAt(list: TabList, tab: ReviewTab, index: number): TabList {
  const from = list.tabs.findIndex((open) => open.reviewId === tab.reviewId)
  const others = list.tabs.filter((open) => open.reviewId !== tab.reviewId)
  const at = Math.max(0, Math.min(from >= 0 && from < index ? index - 1 : index, others.length))
  if (from === at) {
    return list
  }
  const placed = from >= 0 ? list.tabs[from] : { reviewId: tab.reviewId, label: tab.label.slice(0, MAX_LABEL_LENGTH) }
  return {
    tabs: [...others.slice(0, at), placed, ...others.slice(at)],
    closed: list.closed.filter((closed) => closed.reviewId !== tab.reviewId),
  }
}

export function withoutMovedTab(list: TabList, reviewId: number): TabList {
  return hasTab(list, reviewId) ? { ...list, tabs: list.tabs.filter((tab) => tab.reviewId !== reviewId) } : list
}

export function withLabel(list: TabList, reviewId: number, label: string): TabList {
  const short = label.trim().slice(0, MAX_LABEL_LENGTH)
  if (!list.tabs.some((tab) => tab.reviewId === reviewId && tab.label !== short)) {
    return list
  }
  return { ...list, tabs: list.tabs.map((tab) => (tab.reviewId === reviewId ? { ...tab, label: short } : tab)) }
}

export function lastClosed(list: TabList): ReviewTab | undefined {
  return list.closed.at(0)
}

export function neighbourOf(list: TabList, reviewId: number): number | null {
  const index = list.tabs.findIndex((tab) => tab.reviewId === reviewId)
  if (index < 0) {
    return null
  }
  return (list.tabs.at(index + 1) ?? (index > 0 ? list.tabs.at(index - 1) : undefined))?.reviewId ?? null
}

export function steppedTab(list: TabList, activeId: number | null, step: 1 | -1): number | null {
  const count = list.tabs.length
  if (count === 0) {
    return null
  }
  const index = list.tabs.findIndex((tab) => tab.reviewId === activeId)
  const next = index < 0 ? (step > 0 ? 0 : count - 1) : (index + step + count) % count
  return list.tabs[next].reviewId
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

export function parseTab(value: unknown): ReviewTab | null {
  if (!isRecord(value) || typeof value.reviewId !== 'number' || !Number.isSafeInteger(value.reviewId) || value.reviewId <= 0) {
    return null
  }
  return { reviewId: value.reviewId, label: typeof value.label === 'string' ? value.label.slice(0, MAX_LABEL_LENGTH) : '' }
}

function parseTabs(value: unknown): ReviewTab[] {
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
  return { tabs, closed: parseTabs(value.closed).filter((tab) => !open.has(tab.reviewId)).slice(0, MAX_CLOSED_TABS) }
}
