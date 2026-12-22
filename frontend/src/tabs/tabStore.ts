import { useSyncExternalStore } from 'react'

import { withStack, withoutStack, type StackLayout } from './stackTabs'
import { withGroupAt, withGroupChange, withGroupClosed, withNewGroup, withTabInGroup, withoutGroup, type GroupChange, type TabGroup, type TabPlace } from './tabGroups'
import { EMPTY_TABS, lastClosed, withLabel, withStatus, withTab, withTabAt, withoutMovedTabs, withoutTab, type ReviewTab, type TabList, type TabStatus } from './tabList'
import { loadWindowTabs, saveWindowTabs } from './windowTabs'

export { TABS_KEY } from './windowTabs'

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
  place: (tab: ReviewTab, place: TabPlace) => void
  placeGroup: (group: TabGroup, tabs: readonly ReviewTab[], index: number) => void
  release: (reviewIds: readonly number[]) => void
  startGroup: (reviewId: number, groupId: string) => void
  assign: (reviewId: number, groupId: string | null) => void
  changeGroup: (groupId: string, change: GroupChange) => void
  ungroup: (groupId: string) => void
  closeGroup: (groupId: string) => void
  label: (reviewId: number, label: string) => void
  stack: (layout: StackLayout) => void
  unstack: (reviewId: number) => void
  status: (reviewId: number, status: TabStatus) => void
  reopen: () => ReviewTab | undefined
  view: (reviewId: number) => TabView
  remember: (reviewId: number, view: Partial<TabView>) => void
}

export function createTabStore(load: () => TabList = loadWindowTabs, save: (list: TabList) => void = saveWindowTabs): TabStore {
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
    place: (tab, place) => { change(withTabAt(current(), tab, place)) },
    placeGroup: (group, tabs, index) => { change(withGroupAt(current(), group, tabs, index)) },
    release: (reviewIds) => { change(withoutMovedTabs(current(), reviewIds)) },
    startGroup: (reviewId, groupId) => { change(withNewGroup(current(), reviewId, groupId)) },
    assign: (reviewId, groupId) => { change(withTabInGroup(current(), reviewId, groupId)) },
    changeGroup: (groupId, groupChange) => { change(withGroupChange(current(), groupId, groupChange)) },
    ungroup: (groupId) => { change(withoutGroup(current(), groupId)) },
    closeGroup: (groupId) => { change(withGroupClosed(current(), groupId)) },
    label: (reviewId, label) => { change(withLabel(current(), reviewId, label)) },
    stack: (layout) => { change(withStack(current(), layout)) },
    unstack: (reviewId) => { change(withoutStack(current(), reviewId)) },
    status: (reviewId, status) => { change(withStatus(current(), reviewId, status)) },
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
