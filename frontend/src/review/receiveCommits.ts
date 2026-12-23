import { describeError } from '../api/client'
import type { RefreshResult } from '../api/types'
import { windowId } from '../tabs/tabDrag'
import { announceReceived, autoReceiveGate, claimLease, finishLease, leaseWaitMs } from './autoReceive'

export type ReceiveOutcome = { result: RefreshResult } | { error: string }

const NOTHING_FOUND = 'no new commits were found'

export function receiveWaitMs(reviewId: number, headSha: string): number {
  const now = Date.now()
  return Math.max(autoReceiveGate.waitMs(reviewId, headSha, now), leaseWaitMs(reviewId, headSha, windowId, now))
}

export function claimReceive(reviewId: number, headSha: string): boolean {
  return receiveWaitMs(reviewId, headSha) === 0 && claimLease(reviewId, headSha, windowId, Date.now())
}

async function attempt(receive: () => Promise<RefreshResult>): Promise<ReceiveOutcome> {
  try {
    const result = await receive()
    return result.created ? { result } : { error: result.warning ?? NOTHING_FOUND }
  } catch (error) {
    return { error: describeError(error) }
  }
}

export async function receiveCommits(reviewId: number, headSha: string, receive: () => Promise<RefreshResult>): Promise<ReceiveOutcome> {
  autoReceiveGate.started(reviewId, headSha, Date.now())
  const outcome = await attempt(receive)
  finishLease(reviewId, headSha, windowId, Date.now())
  if ('error' in outcome) {
    autoReceiveGate.failed(reviewId, headSha, Date.now())
  } else {
    announceReceived({ reviewId, source: windowId })
  }
  return outcome
}
