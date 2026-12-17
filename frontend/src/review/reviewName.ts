import type { Review, ReviewPullRequest } from '../api/types'
import { REVIEW_FILTER_LABELS, reviewStatus } from './reviewFilter'

export function pullRequestTitle(pull: ReviewPullRequest): string {
  return pull.title?.trim() || 'Pull request'
}

export function reviewDocumentTitle(review: Pick<Review, 'repo_name' | 'head_ref' | 'pull_request'>): string {
  const pull = review.pull_request
  if (!pull) {
    return `${review.repo_name} ${review.head_ref}`
  }
  return `${review.repo_name}#${String(pull.number)} ${pullRequestTitle(pull)}`
}

export function reviewPageTitle(review: Pick<Review, 'repo_name' | 'head_ref' | 'pull_request'>): string {
  const status = reviewStatus(review)
  const title = reviewDocumentTitle(review)
  return status === 'open' ? title : `${REVIEW_FILTER_LABELS[status]}: ${title}`
}
