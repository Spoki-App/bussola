import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useEffectEvent, useRef, useState } from 'react'

import { getJson, postJson } from '../api/client'
import { applyGitHubSync, readPullStack, refreshReceived } from '../api/forge'
import { startPullRequestReview } from '../api/pulls'
import { followPullEvents } from '../api/pullEvents'
import type { ConversationSync, ReviewDetail } from '../api/types'
import { followReceived } from '../review/autoReceive'
import { pullApproval } from '../review/pullApproval'
import { reviewStatus } from '../review/reviewFilter'
import { autoSyncEnabled, useAutoSyncedReviews } from '../settings/autoSync'
import { windowId } from './tabDrag'
import { hasTab, type TabStatus } from './tabList'
import { createCheckSchedule } from './checkSchedule'
import { createReceiveQueue } from './receiveQueue'
import { arrangeStack, type StartReview } from './stackOpening'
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

interface CheckedTab {
  review: ReviewDetail
  status: TabStatus
}

async function readReview(reviewId: number, newCommits: boolean, signal?: AbortSignal): Promise<CheckedTab> {
  const review = await getJson<ReviewDetail>(`/reviews/${String(reviewId)}`, signal)
  return { review, status: tabStatus(review, newCommits) }
}

async function readStatus(reviewId: number, newCommits: boolean, signal?: AbortSignal): Promise<TabStatus> {
  return (await readReview(reviewId, newCommits, signal)).status
}

export async function checkTab(reviewId: number, known: TabStatus | undefined, signal: AbortSignal): Promise<CheckedTab> {
  return readReview(reviewId, await newCommitsOf(reviewId, known), signal)
}

async function checkStack(store: TabStore, review: ReviewDetail, start: StartReview, signal: AbortSignal): Promise<boolean> {
  const stack = await readPullStack(review.id, signal)
  await arrangeStack(store, review, stack, false, start)
  return stack !== null
}

export function useTabChecks(enabled: boolean, activeId: number | null, store: TabStore): void {
  const client = useQueryClient()
  const [schedule] = useState(createCheckSchedule)
  const active = useRef(activeId)
  useEffect(() => {
    active.current = activeId
  }, [activeId])

  const list = useTabList(store)
  const [queueReceive] = useState(() => createReceiveQueue(client))
  const receive = useEffectEvent(({ review, status }: CheckedTab) => {
    const reviewId = review.id
    if (!enabled || !status.newCommits) {
      return
    }
    queueReceive(
      review,
      () => reviewId !== active.current && hasTab(store.list(), reviewId) && autoSyncEnabled(reviewId),
      async () => {
        schedule.missed(reviewId)
        store.status(reviewId, await readStatus(reviewId, false))
      },
    )
  })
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
          readReview(notice.reviewId, notice.result.new_commits, controller.signal).then(
            (checked) => {
              store.status(notice.reviewId, checked.status)
              receive(checked)
            },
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
    return followReceived(({ reviewId, source }) => {
      if (source !== windowId && reviewId !== active.current && hasTab(store.list(), reviewId)) {
        void refreshReceived(client, reviewId)
        readStatus(reviewId, false).then(
          (status) => { store.status(reviewId, status) },
          () => { schedule.missed(reviewId) },
        )
      }
    })
  }, [enabled, schedule, store, client])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const controller = new AbortController()
    const start: StartReview = (repoId, number) => startPullRequestReview(client, repoId, number)
    let running = false
    const run = async () => {
      if (running) {
        return
      }
      running = true
      const stacks = new Set<string>()
      for (const tab of store.list().tabs) {
        if (controller.signal.aborted) {
          break
        }
        if (tab.reviewId === active.current) {
          schedule.checked(tab.reviewId)
        } else if (autoSyncEnabled(tab.reviewId) && schedule.isDue(tab.reviewId, tab.status?.newCommits ?? false)) {
          schedule.checked(tab.reviewId)
          await checkTab(tab.reviewId, tab.status, controller.signal).then(
            async (checked) => {
              const { review, status } = checked
              store.status(tab.reviewId, status)
              receive(checked)
              if (tab.stack && tab.group && !stacks.has(tab.group) && (await checkStack(store, review, start, controller.signal).catch(() => false))) {
                stacks.add(tab.group)
              }
            },
            () => undefined,
          )
        }
      }
      running = false
    }
    const timer = setInterval(() => { void run() }, TAB_CHECK_TICK_MS)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [enabled, schedule, store, client])
}
