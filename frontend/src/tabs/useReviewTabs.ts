import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import type { ReviewDetail } from '../api/types'
import { navigate, reviewPath } from '../navigation'
import { reviewDocumentTitle } from '../review/reviewName'
import { dropReviewCaches } from './reviewCache'
import { useScrollMemory } from './scrollMemory'
import { hasTab, neighbourOf, steppedTab, touched, warmReviews } from './tabList'
import { reviewTabs, useTabList, type TabStore } from './tabStore'

export const WARM_TABS = 2

export function useReviewTabs(activeId: number | null, inApp: boolean, store: TabStore = reviewTabs) {
  const list = useTabList(store)
  const client = useQueryClient()
  const recent = useRef<number[]>([])
  const openIds = inApp ? list.tabs.map((tab) => tab.reviewId) : []
  const openKey = openIds.join(',')

  useEffect(() => {
    if (inApp && activeId !== null) {
      store.open(activeId)
    }
  }, [inApp, activeId, store])

  useEffect(() => {
    const open = new Set(openKey === '' ? [] : openKey.split(',').map(Number))
    const visited = activeId === null ? recent.current : touched(recent.current, activeId)
    recent.current = visited.filter((reviewId) => reviewId === activeId || open.has(reviewId))
    dropReviewCaches(client, warmReviews(recent.current, open, activeId, WARM_TABS))
  }, [activeId, openKey, client])

  const close = useCallback(
    (reviewId: number) => {
      const next = reviewId === activeId ? neighbourOf(store.list(), reviewId) : undefined
      store.close(reviewId)
      if (next !== undefined) {
        navigate(next === null ? '/' : reviewPath(next))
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

  return { list, close, reopen, step }
}

export function useReviewTab(reviewId: number, review: ReviewDetail | undefined, restoreScroll: boolean, store: TabStore = reviewTabs) {
  const title = review ? reviewDocumentTitle(review) : null
  const isTab = useSyncExternalStore(store.subscribe, () => hasTab(store.list(), reviewId), () => false)
  useEffect(() => {
    if (title && isTab) {
      store.label(reviewId, title)
    }
  }, [reviewId, title, isTab, store])
  const [restore] = useState(restoreScroll)
  useScrollMemory(reviewId, store, restore)
  const [initialFocusedId] = useState(() => store.view(reviewId).focusedUnitId)
  const onFocusChange = useCallback((unitId: number | null) => { store.remember(reviewId, { focusedUnitId: unitId }) }, [reviewId, store])
  return useMemo(() => ({ initialFocusedId, onFocusChange }), [initialFocusedId, onFocusChange])
}
