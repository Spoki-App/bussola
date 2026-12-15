import { readStoredJson, writeStored } from '../settings/storage'
import { EMPTY_TABS, parseTabList, type TabList } from './tabList'

export const TABS_KEY = 'bussola.reviewTabs'

export type WindowStart = 'reloaded' | 'opened' | 'launched'

function isSameOrigin(referrer: string, origin: string): boolean {
  try {
    return new URL(referrer).origin === origin
  } catch {
    return false
  }
}

export function windowStart(navigationType: string | undefined, referrer: string, origin: string): WindowStart {
  if (navigationType === 'reload' || navigationType === 'back_forward') {
    return 'reloaded'
  }
  return isSameOrigin(referrer, origin) ? 'opened' : 'launched'
}

function navigationType(): string | undefined {
  if (typeof performance.getEntriesByType !== 'function') {
    return undefined
  }
  const entry = performance.getEntriesByType('navigation').at(0)
  return entry && 'type' in entry && typeof entry.type === 'string' ? entry.type : undefined
}

function currentWindowStart(): WindowStart {
  return windowStart(navigationType(), document.referrer, window.location.origin)
}

export function loadWindowTabs(start: WindowStart = currentWindowStart()): TabList {
  if (start === 'opened') {
    return EMPTY_TABS
  }
  const own = start === 'reloaded' ? readStoredJson(TABS_KEY, 'session') : null
  return parseTabList(own ?? readStoredJson(TABS_KEY))
}

export function saveWindowTabs(list: TabList): void {
  const value = JSON.stringify(list)
  writeStored(TABS_KEY, value, 'session')
  writeStored(TABS_KEY, value)
}
