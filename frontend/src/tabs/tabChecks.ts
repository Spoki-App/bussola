import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { getJson, postJson } from '../api/client'
import { applyGitHubSync } from '../api/forge'
import { followPullEvents } from '../api/pullEvents'
import type { ConversationSync, ReviewDetail } from '../api/types'
import { pullApproval } from '../review/pullApproval'
import { reviewStatus } from '../review/reviewFilter'
import { autoSyncEnabled, useAutoSyncedReviews } from '../settings/autoSync'
import type { TabStatus } from './tabList'
import { createCheckSchedule } from './checkSchedule'
import { useTabList, type TabStore } from './tabStore'

export const TAB_CHECK_TICK_MS = 30 * 1000

export function tabStatus(review: ReviewDetail, newCommits: boolean): TabStatus {
  const pullState = reviewStatus(review)
  return {
    counts: review.counts,
    approved: review.approved,
    total: review.total,
    openThreads: review.open_threads,
    toSend: review.pull_request ? review.unsent_comments : 0,
    newCommits: review.pull_request && pullState === 'open' ? newCommits : false,
    pullRequest: review.pull_request !== null,
    pullState,
    approval: pullApproval(review),
  }
}

async function newCommitsOf(reviewId: number, known: TabStatus | undefined): Promise<boolean> {
  if (known?.pullRequest === false || known?.pullState === 'merged') {
    return false
  }
  try {
    return (await postJson<ConversationSync>(`/reviews/${String(reviewId)}/forge/sync`)).new_commits
  } catch {
    return known?.newCommits ?? false
  }
}

async function readStatus(reviewId: number, newCommits: boolean, signal: AbortSignal): Promise<TabStatus> {
  return tabStatus(await getJson<ReviewDetail>(`/reviews/${String(reviewId)}`, signal), newCommits)
}

export async function checkTab(reviewId: number, known: TabStatus | undefined, signal: AbortSignal): Promise<TabStatus> {
  return readStatus(reviewId, await newCommitsOf(reviewId, known), signal)
}

export function useTabChecks(enabled: boolean, activeId: number | null, store: TabStore): void {
  const client = useQueryClient()
  const [schedule] = useState(createCheckSchedule)
  const active = useRef(activeId)
  useEffect(() => {
    active.current = activeId
  }, [activeId])

  const list = useTabList(store)
  const followed = useAutoSyncedReviews(enabled ? list.tabs.map((tab) => tab.reviewId) : activeId === null ? [] : [activeId])
  const followedKey = followed.sort((first, second) => second - first).join(',')
  useEffect(() => {
    const controller = new AbortController()
    const stop = followPullEvents(
      followedKey === '' ? [] : followedKey.split(',').map(Number),
      (notice) => {
        if (notice.type === 'listening') {
          schedule.listening(notice.reviewId, notice.listening)
          return
        }
        if (notice.type === 'missed') {
          schedule.missed(notice.reviewId)
          return
        }
        schedule.checked(notice.reviewId)
        void applyGitHubSync(client, notice.reviewId, notice.result)
        if (notice.reviewId !== active.current) {
          readStatus(notice.reviewId, notice.result.new_commits, controller.signal).then(
            (status) => { store.status(notice.reviewId, status) },
            () => { schedule.missed(notice.reviewId) },
          )
        }
      },
      schedule.lost,
    )
    return () => {
      controller.abort()
      stop()
      schedule.lost()
    }
  }, [followedKey, client, schedule, store])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const controller = new AbortController()
    let running = false
    const run = async () => {
      if (running || document.hidden) {
        return
      }
      running = true
      for (const tab of store.list().tabs) {
        if (controller.signal.aborted) {
          break
        }
        if (tab.reviewId === active.current) {
          schedule.checked(tab.reviewId)
        } else if (autoSyncEnabled(tab.reviewId) && schedule.isDue(tab.reviewId)) {
          schedule.checked(tab.reviewId)
          await checkTab(tab.reviewId, tab.status, controller.signal).then(
            (status) => { store.status(tab.reviewId, status) },
            () => undefined,
          )
        }
      }
      running = false
    }
    const tick = () => { void run() }
    const timer = setInterval(tick, TAB_CHECK_TICK_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [enabled, schedule, store])
}
