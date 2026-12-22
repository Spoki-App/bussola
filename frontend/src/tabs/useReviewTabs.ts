import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { useGitHubSync } from '../api/forge'
import type { ReviewDetail } from '../api/types'
import { navigate, reviewPath } from '../navigation'
import { reviewDocumentTitle } from '../review/reviewName'
import { dropReviewCaches } from './reviewCache'
import { useScrollMemory } from './scrollMemory'
import { requestStackOpening, useStackTabs } from './stackOpening'
import { TAB_CHANNEL, announceMovedTabs, endTabDrag, parseMovedTabs, randomId, windowId, type Dragged } from './tabDrag'
import { tabStatus, useTabChecks } from './tabChecks'
import { tabsIn, type GroupChange, type TabPlace } from './tabGroups'
import { hasTab, neighbourOf, steppedTab, touched, warmReviews } from './tabList'
import { reviewTabs, useTabList, type TabStore } from './tabStore'

export const WARM_TABS = 2

export interface GroupActions {
  create: (reviewId: number) => string
  assign: (reviewId: number, groupId: string | null) => void
  change: (groupId: string, change: GroupChange) => void
  ungroup: (groupId: string) => void
  close: (groupId: string) => void
}

export function useReviewTabs(activeId: number | null, inApp: boolean, store: TabStore = reviewTabs) {
  const list = useTabList(store)
  const client = useQueryClient()
  const recent = useRef<number[]>([])
  const openIds = inApp ? list.tabs.map((tab) => tab.reviewId) : []
  const openKey = openIds.join(',')

  useEffect(() => {
    if (inApp && activeId !== null) {
      if (!hasTab(store.list(), activeId)) {
        requestStackOpening(activeId)
      }
      store.open(activeId)
    }
  }, [inApp, activeId, store])

  useEffect(() => {
    const open = new Set(openKey === '' ? [] : openKey.split(',').map(Number))
    const visited = activeId === null ? recent.current : touched(recent.current, activeId)
    recent.current = visited.filter((reviewId) => reviewId === activeId || open.has(reviewId))
    dropReviewCaches(client, warmReviews(recent.current, open, activeId, WARM_TABS))
  }, [activeId, openKey, client])

  const leave = useCallback(
    (reviewIds: readonly number[], remove: () => void) => {
      const next = activeId !== null && reviewIds.includes(activeId) ? neighbourOf(store.list(), activeId, reviewIds) : undefined
      remove()
      if (next !== undefined) {
        navigate(next === null ? '/' : reviewPath(next))
      }
    },
    [activeId, store],
  )

  const close = useCallback((reviewId: number) => { leave([reviewId], () => { store.close(reviewId) }) }, [leave, store])

  useTabChecks(inApp, activeId, store)

  const leaveMoved = useRef(leave)
  useEffect(() => {
    leaveMoved.current = leave
  }, [leave])

  useEffect(() => {
    if (!inApp) {
      return
    }
    const channel = new BroadcastChannel(TAB_CHANNEL)
    channel.onmessage = (event: MessageEvent) => {
      const moved = parseMovedTabs(event.data)
      if (moved?.source === windowId) {
        endTabDrag()
        leaveMoved.current(moved.reviewIds, () => { store.release(moved.reviewIds) })
      }
    }
    return () => { channel.close() }
  }, [inApp, store])

  const drop = useCallback(
    (dragged: Dragged, place: TabPlace) => {
      const tabs = 'tab' in dragged ? [dragged.tab] : dragged.tabs
      if ('tab' in dragged) {
        store.place(dragged.tab, place)
      } else {
        store.placeGroup(dragged.group, dragged.tabs, place.index)
      }
      if (dragged.source === windowId) {
        return
      }
      announceMovedTabs({ reviewIds: tabs.map((tab) => tab.reviewId), source: dragged.source })
      const hidden = 'group' in dragged && dragged.group.collapsed
      if (!hidden && !tabs.some((tab) => tab.reviewId === activeId)) {
        navigate(reviewPath(tabs[0].reviewId))
      }
    },
    [activeId, store],
  )

  const reopen = useCallback(() => {
    const tab = store.reopen()
    if (tab) {
      navigate(reviewPath(tab.reviewId))
    }
  }, [store])

  const step = useCallback(
    (direction: 1 | -1) => {
      const next = steppedTab(store.list(), activeId, direction)
      if (next !== null && next !== activeId) {
        navigate(reviewPath(next))
      }
    },
    [activeId, store],
  )

  const groups = useMemo((): GroupActions => {
    const leaveGroup = (groupId: string, remove: () => void) => { leave(tabsIn(store.list(), groupId).map((tab) => tab.reviewId), remove) }
    return {
      create: (reviewId) => {
        const groupId = randomId()
        store.startGroup(reviewId, groupId)
        return groupId
      },
      assign: store.assign,
      change: (groupId, change) => {
        const apply = () => { store.changeGroup(groupId, change) }
        if (change.collapsed) {
          leaveGroup(groupId, apply)
        } else {
          apply()
        }
      },
      ungroup: store.ungroup,
      close: (groupId) => { leaveGroup(groupId, () => { store.closeGroup(groupId) }) },
    }
  }, [leave, store])

  return { list, close, reopen, step, drop, groups }
}

export function useReviewTab(reviewId: number, review: ReviewDetail | undefined, restoreScroll: boolean, store: TabStore = reviewTabs) {
  const title = review ? reviewDocumentTitle(review) : null
  const isTab = useSyncExternalStore(store.subscribe, () => hasTab(store.list(), reviewId), () => false)
  const newCommits = useGitHubSync(reviewId, review?.pull_request ? review.latest_revision?.head_sha : undefined).data?.new_commits ?? false
  useEffect(() => {
    if (title && isTab) {
      store.label(reviewId, title)
    }
  }, [reviewId, title, isTab, store])
  useEffect(() => {
    if (review && isTab) {
      store.status(reviewId, tabStatus(review, newCommits))
    }
  }, [reviewId, review, newCommits, isTab, store])
  useStackTabs(review, isTab, store)
  const [restore] = useState(restoreScroll)
  useScrollMemory(reviewId, store, restore)
  const [initialFocusedId] = useState(() => store.view(reviewId).focusedUnitId)
  const onFocusChange = useCallback((unitId: number | null) => { store.remember(reviewId, { focusedUnitId: unitId }) }, [reviewId, store])
  return useMemo(() => ({ initialFocusedId, onFocusChange }), [initialFocusedId, onFocusChange])
}
