import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'

import { describeError } from '../api/client'
import { OPEN_PULL_REQUEST, refreshReceived, useReceive } from '../api/forge'
import type { ConversationSync, RefreshResult, ReviewDetail } from '../api/types'
import { announceReceived, autoReceiveGate, claimLease, finishLease, followReceived, leaseWaitMs } from '../review/autoReceive'
import { useAutoSyncHeld } from '../review/autoSyncHold'
import { useAutoSync } from '../settings/autoSync'
import { windowId } from '../tabs/tabDrag'

export type AutoReceiveStatus =
  | { phase: 'off' }
  | { phase: 'idle' }
  | { phase: 'receiving' }
  | { phase: 'deferred' }
  | { phase: 'failed'; error: string }

interface Options {
  review: ReviewDetail
  conversation: ConversationSync | undefined
  manualBusy: boolean
  onReceived: (result: RefreshResult) => void
}

function subscribeVisibility(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener)
  return () => { document.removeEventListener('visibilitychange', listener) }
}

export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => !document.hidden)
}

export function wantsAutoReceive(enabled: boolean, review: ReviewDetail, conversation: ConversationSync | undefined): boolean {
  return (
    enabled &&
    review.pull_request?.state === OPEN_PULL_REQUEST &&
    conversation?.state === OPEN_PULL_REQUEST &&
    conversation.new_commits &&
    review.latest_revision !== null
  )
}

export function useAutoReceive({ review, conversation, manualBusy, onReceived }: Options): { status: AutoReceiveStatus; pending: boolean } {
  const reviewId = review.id
  const client = useQueryClient()
  const enabled = useAutoSync(reviewId)
  const held = useAutoSyncHeld()
  const visible = useDocumentVisible()
  const receive = useReceive(reviewId)
  const [failure, setFailure] = useState<{ headSha: string; error: string } | null>(null)
  const [retries, setRetries] = useState(0)
  const headSha = review.latest_revision?.head_sha
  const wanted = wantsAutoReceive(enabled, review, conversation)
  const blocked = !visible || held || manualBusy || receive.isPending
  const received = useEffectEvent(onReceived)

  useEffect(
    () =>
      followReceived((notice) => {
        if (notice.reviewId === reviewId && notice.source !== windowId) {
          void refreshReceived(client, reviewId)
        }
      }),
    [client, reviewId],
  )

  useEffect(() => {
    if (!manualBusy || headSha === undefined) {
      return undefined
    }
    return () => { autoReceiveGate.started(reviewId, headSha, Date.now()) }
  }, [manualBusy, headSha, reviewId])

  const run = useEffectEvent((sha: string) => {
    const now = Date.now()
    autoReceiveGate.started(reviewId, sha, now)
    const settle = (error: string | null, result?: RefreshResult) => {
      const at = Date.now()
      finishLease(reviewId, sha, windowId, at)
      if (error === null && result) {
        setFailure(null)
        announceReceived({ reviewId, source: windowId })
        received(result)
        return
      }
      autoReceiveGate.failed(reviewId, sha, at)
      setFailure({ headSha: sha, error: error ?? 'no new commits were found' })
    }
    receive.mutateAsync(undefined).then(
      (result) => { settle(result.created ? null : (result.warning ?? 'no new commits were found'), result) },
      (error: unknown) => { settle(describeError(error)) },
    )
  })

  useEffect(() => {
    if (!wanted || blocked || headSha === undefined) {
      return undefined
    }
    const now = Date.now()
    const wait = Math.max(autoReceiveGate.waitMs(reviewId, headSha, now), leaseWaitMs(reviewId, headSha, windowId, now))
    if (wait === 0 && claimLease(reviewId, headSha, windowId, now)) {
      run(headSha)
      return undefined
    }
    const timer = setTimeout(() => { setRetries((count) => count + 1) }, Math.max(wait, 1000))
    return () => { clearTimeout(timer) }
  }, [wanted, blocked, headSha, reviewId, retries])

  return { status: autoReceiveStatus(enabled, wanted, receive.isPending, held, failure, headSha), pending: receive.isPending }
}

function autoReceiveStatus(
  enabled: boolean,
  wanted: boolean,
  receiving: boolean,
  held: boolean,
  failure: { headSha: string; error: string } | null,
  headSha: string | undefined,
): AutoReceiveStatus {
  if (!enabled) {
    return { phase: 'off' }
  }
  if (receiving) {
    return { phase: 'receiving' }
  }
  if (!wanted) {
    return { phase: 'idle' }
  }
  if (failure && failure.headSha === headSha) {
    return { phase: 'failed', error: failure.error }
  }
  return held ? { phase: 'deferred' } : { phase: 'idle' }
}
