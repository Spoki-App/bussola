import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { usePullStack } from '../api/forge'
import { startPullRequestReview } from '../api/pulls'
import type { PullStack, Review, ReviewDetail } from '../api/types'
import { navigate, reviewPath } from '../navigation'
import { pullRequestLabel, reviewDocumentTitle } from '../review/reviewName'
import { useTabbedDisplay } from './displayMode'
import { stackGroupId, stackGroupName, type StackMember } from './stackTabs'
import { groupOf } from './tabGroups'
import type { TabStore } from './tabStore'

export type StackReview = Pick<Review, 'id' | 'repo_id' | 'repo_name'>
export type StartReview = (repoId: number, number: number) => Promise<ReviewDetail>

const openingRequests = new Set<number>()
const arranging = new Map<string, Promise<void>>()

export function requestStackOpening(reviewId: number): void {
  openingRequests.add(reviewId)
}

export function openReviewTab(reviewId: number): void {
  requestStackOpening(reviewId)
  navigate(reviewPath(reviewId))
}

export function takeStackOpening(reviewId: number): boolean {
  return openingRequests.delete(reviewId)
}

async function member(review: StackReview, pull: PullStack['pulls'][number], start: StartReview): Promise<StackMember | null> {
  if (pull.review_id !== null) {
    return { reviewId: pull.review_id, label: pullRequestLabel(review.repo_name, pull), position: pull.position }
  }
  try {
    const started = await start(review.repo_id, pull.number)
    return { reviewId: started.id, label: reviewDocumentTitle(started), position: pull.position }
  } catch {
    return null
  }
}

async function arrange(store: TabStore, review: StackReview, stack: PullStack, requested: boolean, start: StartReview): Promise<void> {
  const groupId = stackGroupId(review.repo_id, stack.number)
  const list = store.list()
  const group = groupOf(list, groupId)
  const own = stack.pulls.some((pull) => pull.review_id === review.id)
  if (!own) {
    store.unstack(review.id)
  }
  const opening = own && requested
  if (!opening && !group) {
    return
  }
  const known = new Set(group?.stackPulls ?? [])
  const grouped = new Set(list.tabs.filter((tab) => tab.group === groupId).map((tab) => tab.reviewId))
  const wanted = stack.pulls.filter((pull) => opening || !known.has(pull.number) || (pull.review_id !== null && grouped.has(pull.review_id)))
  const members: StackMember[] = []
  for (const pull of wanted) {
    const found = await member(review, pull, start)
    if (found) {
      members.push(found)
    }
  }
  store.stack({ groupId, name: stackGroupName(stack), size: stack.pulls.length, members, pulls: stack.pulls.map((pull) => pull.number), reveal: opening })
}

export function arrangeStack(store: TabStore, review: StackReview, stack: PullStack | null, requested: boolean, start: StartReview): Promise<void> {
  if (stack === null) {
    store.unstack(review.id)
    return Promise.resolve()
  }
  const key = stackGroupId(review.repo_id, stack.number)
  const next = (arranging.get(key) ?? Promise.resolve()).then(() => arrange(store, review, stack, requested, start))
  arranging.set(key, next)
  return next.finally(() => {
    if (arranging.get(key) === next) {
      arranging.delete(key)
    }
  })
}

export function useStackTabs(review: ReviewDetail | undefined, inTab: boolean, store: TabStore): void {
  const client = useQueryClient()
  const tabbed = useTabbedDisplay()
  const isTab = inTab && !tabbed
  const reviewId = review?.id ?? 0
  const repoId = review?.repo_id ?? 0
  const repoName = review?.repo_name ?? ''
  const loaded = review !== undefined
  const pullRequest = review?.pull_request != null
  const stack = usePullStack(reviewId, isTab && pullRequest).data
  useEffect(() => {
    if (loaded && !pullRequest) {
      takeStackOpening(reviewId)
    }
  }, [loaded, pullRequest, reviewId])
  useEffect(() => {
    if (!isTab || !pullRequest || stack === undefined) {
      return
    }
    const start: StartReview = (repo, number) => startPullRequestReview(client, repo, number)
    void arrangeStack(store, { id: reviewId, repo_id: repoId, repo_name: repoName }, stack, takeStackOpening(reviewId), start)
  }, [stack, isTab, pullRequest, reviewId, repoId, repoName, client, store])
}
