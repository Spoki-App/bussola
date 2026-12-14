import type { PublishResult, SyncResult } from '../api/types'
import { plural } from './text'

export function sentCount(published: PublishResult | null): number {
  return published?.outcomes.filter((outcome) => outcome.status === 'published' || outcome.status === 'updated').length ?? 0
}

export function notSentMessage(unsent: number, reason: string): string {
  return `${plural(unsent, 'comment')} not sent yet and kept for later: ${reason}`
}

export function syncMessage(result: SyncResult): string {
  const { refresh, published, publish_error: publishError, marked_viewed: markedViewed, viewed_error: viewedError } = result
  const parts = [refresh.created ? `New commits found: revision ${String(refresh.revision.number)} recorded.` : 'No new commits.']
  if (refresh.warning) {
    parts.push(refresh.warning)
  }
  const sent = sentCount(published)
  if (sent > 0) {
    parts.push(`Sent ${plural(sent, 'comment')} to GitHub.`)
  }
  if (published?.stopped) {
    parts.push(`${notSentMessage(result.unsent_comments, published.stopped)} Press Sync to send them.`)
  }
  if (publishError) {
    parts.push(`Comments not sent: ${publishError}`)
  }
  if (markedViewed.length > 0) {
    parts.push(`Marked ${plural(markedViewed.length, 'approved file')} as viewed on GitHub.`)
  }
  if (viewedError) {
    parts.push(`Files not marked as viewed: ${viewedError}`)
  }
  return parts.join(' ')
}
