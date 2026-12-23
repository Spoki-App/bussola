import type { QueryClient } from '@tanstack/react-query'

import { refreshReceived, requestReceive } from '../api/forge'
import type { ReviewDetail } from '../api/types'
import { claimReceive, receiveCommits } from '../review/receiveCommits'

export type ReceiveQueue = (review: ReviewDetail, stillWanted: () => boolean, onReceived: () => Promise<void>) => void

async function receiveInBackground(client: QueryClient, review: ReviewDetail): Promise<boolean> {
  const headSha = review.latest_revision?.head_sha
  if (headSha === undefined || !claimReceive(review.id, headSha)) {
    return false
  }
  const outcome = await receiveCommits(review.id, headSha, () => requestReceive(review.id))
  if ('error' in outcome) {
    return false
  }
  await refreshReceived(client, review.id)
  return true
}

export function createReceiveQueue(client: QueryClient): ReceiveQueue {
  const queued = new Set<number>()
  let last = Promise.resolve()
  return (review, stillWanted, onReceived) => {
    if (queued.has(review.id)) {
      return
    }
    queued.add(review.id)
    last = last
      .then(async () => {
        if (stillWanted() && (await receiveInBackground(client, review))) {
          await onReceived()
        }
      })
      .catch(() => undefined)
      .finally(() => { queued.delete(review.id) })
  }
}
