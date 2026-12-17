import type { PullApproval, Review } from '../api/types'
import { reviewStatus } from './reviewFilter'

export const PULL_APPROVAL_LABELS: Record<PullApproval, string> = { approved: 'Approved', changes_requested: 'Changes requested' }

export function isPullApproval(value: unknown): value is PullApproval {
  return typeof value === 'string' && Object.hasOwn(PULL_APPROVAL_LABELS, value)
}

export function pullApproval(review: Pick<Review, 'pull_request'>): PullApproval | null {
  return reviewStatus(review) === 'open' ? (review.pull_request?.approval ?? null) : null
}
