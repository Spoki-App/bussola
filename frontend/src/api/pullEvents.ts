import { isRecord } from '../settings/storage'
import type { ConversationSync } from './types'

export const RECONNECT_MS = 60 * 1000

export type PullNotice =
  | { type: 'listening'; reviewId: number; listening: boolean }
  | { type: 'synced'; reviewId: number; result: ConversationSync }
  | { type: 'missed'; reviewId: number }

function parseResult(value: unknown): ConversationSync | null {
  return isRecord(value) && typeof value.changes === 'number' && typeof value.new_commits === 'boolean' && typeof value.state === 'string'
    ? { changes: value.changes, new_commits: value.new_commits, state: value.state }
    : null
}

export function parseNotice(data: unknown): PullNotice | null {
  let value: unknown
  try {
    value = JSON.parse(String(data))
  } catch {
    return null
  }
  if (!isRecord(value) || typeof value.review_id !== 'number') {
    return null
  }
  const reviewId = value.review_id
  if (value.type === 'listening' && typeof value.listening === 'boolean') {
    return { type: 'listening', reviewId, listening: value.listening }
  }
  if (value.type === 'missed') {
    return { type: 'missed', reviewId }
  }
  const result = value.type === 'synced' ? parseResult(value.result) : null
  return result && { type: 'synced', reviewId, result }
}

export function followPullEvents(reviewIds: readonly number[], onNotice: (notice: PullNotice) => void, onLost: () => void): () => void {
  if (reviewIds.length === 0 || !('EventSource' in window)) {
    return () => undefined
  }
  const url = `/api/pulls/events?${reviewIds.map((reviewId) => `review=${String(reviewId)}`).join('&')}`
  let source: EventSource | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const connect = () => {
    const opened = new EventSource(url)
    source = opened
    opened.onmessage = (event: MessageEvent) => {
      const notice = parseNotice(event.data)
      if (notice) {
        onNotice(notice)
      }
    }
    opened.onerror = () => {
      onLost()
      if (opened.readyState === EventSource.CLOSED) {
        timer = setTimeout(connect, RECONNECT_MS)
      }
    }
  }
  connect()
  return () => {
    clearTimeout(timer)
    source?.close()
  }
}
