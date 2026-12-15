import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { REVIEW_KEY_ROOTS, dropReviewCaches, reviewIdOfKey } from './reviewCache'

const API_SOURCES = import.meta.glob<string>(['../api/*.ts', '!../api/*.test.ts'], { query: '?raw', import: 'default', eager: true })
const KEYED_BY_REVIEW = [/\['([a-z-]+)', reviewId\b/g, /\(reviewId: number[^)]*\) => \['([a-z-]+)'/g]

function reviewKeyRootsInApi(): Set<string> {
  const roots = new Set<string>()
  for (const source of Object.values(API_SOURCES)) {
    for (const pattern of KEYED_BY_REVIEW) {
      for (const match of source.matchAll(pattern)) {
        roots.add(match[1])
      }
    }
  }
  return roots
}

describe('review caches', () => {
  it('knows every query and mutation key that holds data of one review', () => {
    const roots = reviewKeyRootsInApi()

    expect(roots.size).toBeGreaterThan(10)
    expect([...roots].filter((root) => !REVIEW_KEY_ROOTS.has(root))).toEqual([])
  })

  it('reads the review of review keys only', () => {
    expect(reviewIdOfKey(['units', 4, 2, 'all'])).toBe(4)
    expect(reviewIdOfKey(['reviews', 4])).toBeNull()
    expect(reviewIdOfKey(['ai', 4])).toBeNull()
    expect(reviewIdOfKey(['review'])).toBeNull()
    expect(reviewIdOfKey(undefined)).toBeNull()
  })

  it('drops the data of other reviews, but not queries still on screen', () => {
    const client = new QueryClient()
    client.setQueryData(['review', 1], { id: 1 })
    client.setQueryData(['diff', 2, 5], { rows: [] })
    client.setQueryData(['review', 3], { id: 3 })
    const unsubscribe = new QueryObserver(client, { queryKey: ['review', 3], queryFn: () => ({ id: 3 }), staleTime: Infinity }).subscribe(() => undefined)

    dropReviewCaches(client, new Set([1]))

    expect(client.getQueryData(['review', 1])).toEqual({ id: 1 })
    expect(client.getQueryData(['diff', 2, 5])).toBeUndefined()
    expect(client.getQueryData(['review', 3])).toEqual({ id: 3 })
    unsubscribe()
  })
})
