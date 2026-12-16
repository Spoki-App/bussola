import { skipToken, useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'

import { postJson } from './client'
import type { CommentChecksResult } from './types'

interface AiCall {
  target: string
  call_id: string
}

const checksKey = (reviewId: number) => ['comment-checks', reviewId] as const
const runKey = (reviewId: number) => ['check-comments', reviewId] as const

export function mergeChecks(previous: CommentChecksResult | undefined, next: CommentChecksResult): CommentChecksResult {
  if (previous?.revision_id !== next.revision_id) {
    return next
  }
  const answered = new Set(next.checks.map((check) => check.comment_id))
  return { ...next, checks: [...previous.checks.filter((check) => !answered.has(check.comment_id)), ...next.checks] }
}

export function useCommentChecksResult(reviewId: number) {
  return useQuery<CommentChecksResult>({ queryKey: checksKey(reviewId), queryFn: skipToken, staleTime: Infinity, gcTime: Infinity }).data
}

export function useCheckComments(reviewId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationKey: runKey(reviewId),
    mutationFn: (request: AiCall) => postJson<CommentChecksResult>(`/reviews/${String(reviewId)}/comments/check`, request),
    onSuccess: (result) => {
      client.setQueryData<CommentChecksResult>(checksKey(reviewId), (previous) => mergeChecks(previous, result))
    },
  })
}

export function usePendingCommentChecks(reviewId: number): string[] {
  return useMutationState({
    filters: { mutationKey: runKey(reviewId), status: 'pending' },
    select: (mutation) => (mutation.state.variables as AiCall).call_id,
  })
}
