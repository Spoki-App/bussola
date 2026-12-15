import { useSyncExternalStore } from 'react'

import { readStoredJson, writeStored } from '../settings/storage'
import { EMPTY_TABS, lastClosed, parseTabList, withLabel, withTab, withoutTab, type ReviewTab, type TabList } from './tabList'

export const TABS_KEY = 'bussola.reviewTabs'

export interface ScrollAnchor {
  unitId: number
  offset: number
}

export interface TabView {
  focusedUnitId: number | null
  anchor: ScrollAnchor | null
}

const NO_VIEW: TabView = { focusedUnitId: null, anchor: null }

export interface TabStore {
  list: () => TabList
  subscribe: (listener: () => void) => () => void
  open: (reviewId: number) => void
  close: (reviewId: number) => void
  label: (reviewId: number, label: string) => void
  reopen: () => ReviewTab | undefined
  view: (reviewId: number) => TabView
  remember: (reviewId: number, view: Partial<TabView>) => void
}

export function createTabStore(load: () => TabList = () => parseTabList(readStoredJson(TABS_KEY)), save: (list: TabList) => void = (list) => { writeStored(TABS_KEY, JSON.stringify(list)) }): TabStore {
  let list: TabList | null = null
  const views = new Map<number, TabView>()
  const listeners = new Set<() => void>()
  const current = () => {
    list ??= load()
    return list
  }
  const change = (next: TabList) => {
    if (next === current()) {
      return
    }
    list = next
    for (const view of views.keys()) {
      if (!next.tabs.some((tab) => tab.reviewId === view)) {
        views.delete(view)
      }
    }
    save(next)
    listeners.forEach((listener) => { listener() })
  }
  return {
    list: current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    open: (reviewId) => { change(withTab(current(), reviewId)) },
    close: (reviewId) => { change(withoutTab(current(), reviewId)) },
    label: (reviewId, label) => { change(withLabel(current(), reviewId, label)) },
    reopen: () => {
      const tab = lastClosed(current())
      if (tab) {
        change(withTab(current(), tab.reviewId))
      }
      return tab
    },
    view: (reviewId) => views.get(reviewId) ?? NO_VIEW,
    remember: (reviewId, view) => {
      if (current().tabs.some((tab) => tab.reviewId === reviewId)) {
        views.set(reviewId, { ...(views.get(reviewId) ?? NO_VIEW), ...view })
      }
    },
  }
}

export const reviewTabs = createTabStore()

export function useTabList(store: TabStore = reviewTabs): TabList {
  return useSyncExternalStore(store.subscribe, store.list, () => EMPTY_TABS)
}
