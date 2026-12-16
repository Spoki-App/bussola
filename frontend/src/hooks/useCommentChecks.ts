import { useMemo } from 'react'

import { newCallId, useCancelAiCall } from '../api/ai'
import { useCheckComments, useCommentChecksResult, usePendingCommentChecks } from '../api/commentChecks'
import type { CommentCheck, CommentChecksResult, ReviewDetail } from '../api/types'

export interface CommentChecksState {
  pending: boolean
  result: CommentChecksResult | null
  checks: ReadonlyMap<string, CommentCheck>
  error: Error | null
  run: (target: string) => void
  cancel: () => void
}

export function useCommentChecks(reviewId: number, review: ReviewDetail | undefined): CommentChecksState {
  const check = useCheckComments(reviewId)
  const running = usePendingCommentChecks(reviewId)
  const cancelCall = useCancelAiCall()
  const found = useCommentChecksResult(reviewId)
  const revisionId = review?.latest_revision?.id
  const result = found !== undefined && found.revision_id === revisionId ? found : null
  const toCheck = review?.comments_to_check
  const checks = useMemo(() => {
    const current = new Set(toCheck)
    return new Map((result?.checks ?? []).filter((item) => current.has(item.comment_id)).map((item) => [item.comment_id, item]))
  }, [result, toCheck])
  return {
    pending: running.length > 0,
    result,
    checks,
    error: check.error ?? cancelCall.error,
    run: (target) => {
      cancelCall.reset()
      check.mutate({ target, call_id: newCallId() })
    },
    cancel: () => {
      for (const callId of running) {
        cancelCall.mutate(callId)
      }
    },
  }
}
