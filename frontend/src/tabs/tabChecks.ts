import { useEffect, useRef } from 'react'

import { getJson, postJson } from '../api/client'
import { GITHUB_SYNC_INTERVAL_MS } from '../api/forge'
import type { ConversationSync, ReviewDetail } from '../api/types'
import type { TabStatus } from './tabList'
import type { TabStore } from './tabStore'

export const TAB_CHECK_TICK_MS = 30 * 1000

export function tabStatus(review: ReviewDetail, newCommits: boolean): TabStatus {
  return {
    counts: review.counts,
    approved: review.approved,
    total: review.total,
    openThreads: review.open_threads,
    toSend: review.pull_request ? review.unsent_comments : 0,
    newCommits: review.pull_request ? newCommits : false,
    pullRequest: review.pull_request !== null,
  }
}

async function newCommitsOf(reviewId: number, known: TabStatus | undefined): Promise<boolean> {
  if (known?.pullRequest === false) {
    return false
  }
  try {
    return (await postJson<ConversationSync>(`/reviews/${String(reviewId)}/forge/sync`)).new_commits
  } catch {
    return known?.newCommits ?? false
  }
}

export async function checkTab(reviewId: number, known: TabStatus | undefined, signal: AbortSignal): Promise<TabStatus> {
  const newCommits = await newCommitsOf(reviewId, known)
  return tabStatus(await getJson<ReviewDetail>(`/reviews/${String(reviewId)}`, signal), newCommits)
}

export function useTabChecks(enabled: boolean, activeId: number | null, store: TabStore): void {
  const active = useRef(activeId)
  useEffect(() => {
    active.current = activeId
  }, [activeId])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const controller = new AbortController()
    let lastRun = Date.now() - GITHUB_SYNC_INTERVAL_MS
    let running = false
    const run = async () => {
      if (running || document.hidden || Date.now() - lastRun < GITHUB_SYNC_INTERVAL_MS) {
        return
      }
      running = true
      lastRun = Date.now()
      for (const tab of store.list().tabs) {
        if (controller.signal.aborted) {
          break
        }
        if (tab.reviewId !== active.current) {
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
  }, [enabled, store])
}
