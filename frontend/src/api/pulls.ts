import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { ApiError, getJson, postJson } from './client'
import { invalidate, keys, useInvalidatingMutation } from './hooks'
import type { PullRequestList, PullSyncResult, ReviewDetail } from './types'

const allPullsKey = ['pulls'] as const
const pullsKey = (repoId: number) => [...allPullsKey, repoId] as const

export function usePullRequests(repoId: number) {
  return useQuery({ queryKey: pullsKey(repoId), queryFn: () => getJson<PullRequestList>(`/repos/${String(repoId)}/pulls`), retry: false })
}

export async function startPullRequestReview(client: QueryClient, repoId: number, number: number): Promise<ReviewDetail> {
  const review = await postJson<ReviewDetail>(`/repos/${String(repoId)}/pulls/${String(number)}/review`)
  await invalidate(client, [keys.reviews(repoId), pullsKey(repoId)])
  return review
}

export function useReviewPullRequest(repoId: number) {
  return useInvalidatingMutation([keys.reviews(repoId), pullsKey(repoId)], (number: number) =>
    postJson<ReviewDetail>(`/repos/${String(repoId)}/pulls/${String(number)}/review`),
  )
}

export function useSyncPullRequests(repoId: number) {
  return useInvalidatingMutation([keys.reviews(repoId), pullsKey(repoId)], () => postJson<PullSyncResult>(`/repos/${String(repoId)}/pulls/sync`))
}

export function useSyncAllPullRequests() {
  return useInvalidatingMutation([keys.allReviews, allPullsKey], () => postJson<PullSyncResult>('/pulls/sync'))
}

export function useOpenPullRequestLink() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (url: string) => postJson<ReviewDetail>('/pulls/open', { url }),
    onSuccess: (review) => invalidate(client, [keys.repos, keys.reviews(review.repo_id)]),
  })
}

const NO_LOCAL_CLONE = 'no_local_clone'

export function isMissingClone(error: unknown): boolean {
  return error instanceof ApiError && error.code === NO_LOCAL_CLONE
}
