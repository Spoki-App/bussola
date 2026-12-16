import type { QueryClient, QueryKey } from '@tanstack/react-query'

export const REVIEW_KEY_ROOTS: ReadonlySet<string> = new Set([
  'review',
  'units',
  'diff',
  'threads',
  'moves',
  'compare',
  'navigation',
  'navigation-index',
  'source',
  'line-length',
  'descriptions',
  'describe',
  'ai-chat',
  'send-ai-chat',
  'ai-review',
  'ai-review-runs',
  'run-ai-review',
  'rate-impact',
  'comment-checks',
  'check-comments',
  'forge',
  'github-sync',
  'mentions',
])

export function reviewIdOfKey(key: QueryKey | undefined): number | null {
  if (!key || typeof key[0] !== 'string' || !REVIEW_KEY_ROOTS.has(key[0])) {
    return null
  }
  const reviewId = key[1]
  return typeof reviewId === 'number' ? reviewId : null
}

function isCold(key: QueryKey | undefined, kept: ReadonlySet<number>): boolean {
  const reviewId = reviewIdOfKey(key)
  return reviewId !== null && !kept.has(reviewId)
}

export function dropReviewCaches(client: QueryClient, kept: ReadonlySet<number>): void {
  const queries = client.getQueryCache()
  for (const query of queries.findAll({ predicate: (found) => isCold(found.queryKey, kept) && found.getObserversCount() === 0 })) {
    void query.cancel()
    queries.remove(query)
  }
  const mutations = client.getMutationCache()
  for (const mutation of mutations.findAll({ predicate: (found) => isCold(found.options.mutationKey, kept) && found.state.status !== 'pending' })) {
    mutations.remove(mutation)
  }
}
