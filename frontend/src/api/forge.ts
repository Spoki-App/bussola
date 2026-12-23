import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { useAutoSync } from '../settings/autoSync'
import { getJson, postJson, putJson } from './client'
import { invalidate, keys, useInvalidatingMutation } from './hooks'
import { mentionsKey } from './mentions'
import { threadsKey } from './threads'
import type { ConversationSync, ForgeOverview, MergeOptions, MergeRequest, MergeResult, PullStack, RefreshResult, ReviewEvent, ReviewSubmitResult, SyncResult } from './types'

const forgeKey = (reviewId: number) => ['forge', reviewId] as const
const githubSyncKey = (reviewId: number) => ['github-sync', reviewId] as const
const stackKey = (reviewId: number) => [...forgeKey(reviewId), 'stack'] as const

export const GITHUB_SYNC_INTERVAL_MS = 3 * 60 * 1000
const GITHUB_SYNC_STALE_MS = 60 * 1000
export const OPEN_PULL_REQUEST = 'OPEN'

export function useForge(reviewId: number) {
  return useQuery({ queryKey: forgeKey(reviewId), queryFn: ({ signal }) => getJson<ForgeOverview>(`/reviews/${String(reviewId)}/forge`, signal), retry: false, staleTime: GITHUB_SYNC_STALE_MS })
}

export function useLinkPullRequest(reviewId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (prNumber: number) => putJson<ForgeOverview>(`/reviews/${String(reviewId)}/forge`, { pr_number: prNumber }),
    onSuccess: (overview) => {
      client.setQueryData(forgeKey(reviewId), overview)
      void client.invalidateQueries({ queryKey: mentionsKey(reviewId) })
    },
  })
}

const syncedKeys = (reviewId: number) => [keys.units(reviewId), keys.review(reviewId), threadsKey(reviewId), forgeKey(reviewId)]

export function refreshReceived(client: QueryClient, reviewId: number) {
  return invalidate(client, syncedKeys(reviewId))
}

export function requestReceive(reviewId: number) {
  return postJson<RefreshResult>(`/reviews/${String(reviewId)}/refresh`, { fetch: true })
}

export function useReceive(reviewId: number) {
  return useInvalidatingMutation(syncedKeys(reviewId), () => requestReceive(reviewId))
}

export function useSync(reviewId: number) {
  return useInvalidatingMutation(syncedKeys(reviewId), () =>
    postJson<SyncResult>(`/reviews/${String(reviewId)}/sync`),
  )
}

export function useSubmitReview(reviewId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (request: { event: ReviewEvent; body: string }) => postJson<ReviewSubmitResult>(`/reviews/${String(reviewId)}/forge/review`, request),
    onSuccess: (result) => {
      if (result.published.review_url && !result.published.stopped) {
        client.setQueryData<ForgeOverview>(forgeKey(reviewId), (overview) => overview && { ...overview, viewer_reviewed_at: new Date().toISOString() })
      }
    },
    onSettled: () => {
      void invalidate(client, [keys.review(reviewId), threadsKey(reviewId), githubSyncKey(reviewId)])
    },
  })
}

function refreshSynced(client: QueryClient, reviewId: number, result: ConversationSync) {
  const stale = result.changes > 0 ? [keys.review(reviewId), keys.units(reviewId), threadsKey(reviewId), forgeKey(reviewId)] : [keys.review(reviewId), stackKey(reviewId)]
  return invalidate(client, stale)
}

export async function applyGitHubSync(client: QueryClient, reviewId: number, result: ConversationSync): Promise<void> {
  client.setQueriesData<ConversationSync>({ queryKey: githubSyncKey(reviewId) }, result)
  await refreshSynced(client, reviewId, result)
}

export function githubSyncInterval(auto: boolean, state: string | undefined): number | false {
  return auto && (state ?? OPEN_PULL_REQUEST) === OPEN_PULL_REQUEST ? GITHUB_SYNC_INTERVAL_MS : false
}

export function useGitHubSync(reviewId: number, headSha: string | undefined) {
  const client = useQueryClient()
  const auto = useAutoSync(reviewId)
  return useQuery({
    queryKey: [...githubSyncKey(reviewId), headSha],
    queryFn: async () => {
      const result = await postJson<ConversationSync>(`/reviews/${String(reviewId)}/forge/sync`)
      await refreshSynced(client, reviewId, result)
      return result
    },
    enabled: auto && headSha !== undefined,
    refetchInterval: (query) => githubSyncInterval(auto, query.state.data?.state),
    refetchIntervalInBackground: true,
    staleTime: GITHUB_SYNC_STALE_MS,
    retry: false,
  })
}

export function readPullStack(reviewId: number, signal?: AbortSignal) {
  return getJson<PullStack | null>(`/reviews/${String(reviewId)}/forge/stack`, signal)
}

export function usePullStack(reviewId: number, enabled: boolean) {
  return useQuery({ queryKey: stackKey(reviewId), queryFn: ({ signal }) => readPullStack(reviewId, signal), enabled, staleTime: GITHUB_SYNC_STALE_MS, retry: false })
}

export function useMergeOptions(reviewId: number) {
  return useQuery({ queryKey: [...forgeKey(reviewId), 'merge'], queryFn: ({ signal }) => getJson<MergeOptions>(`/reviews/${String(reviewId)}/forge/merge`, signal), retry: false })
}

export function useMerge(reviewId: number) {
  return useInvalidatingMutation([keys.review(reviewId), forgeKey(reviewId), threadsKey(reviewId)], (request: MergeRequest) =>
    postJson<MergeResult>(`/reviews/${String(reviewId)}/forge/merge`, request),
  )
}
