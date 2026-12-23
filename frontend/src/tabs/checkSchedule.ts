import { GITHUB_SYNC_INTERVAL_MS } from '../api/forge'

export const LISTENED_CHECK_INTERVAL_MS = 10 * 60 * 1000

export interface CheckSchedule {
  isDue: (reviewId: number, behind: boolean) => boolean
  checked: (reviewId: number) => void
  missed: (reviewId: number) => void
  listening: (reviewId: number, listening: boolean) => void
  lost: () => void
}

export function createCheckSchedule(): CheckSchedule {
  const lastChecks = new Map<number, number>()
  const listened = new Set<number>()
  return {
    isDue: (reviewId, behind) => {
      const last = lastChecks.get(reviewId)
      return last === undefined || Date.now() - last >= (listened.has(reviewId) && !behind ? LISTENED_CHECK_INTERVAL_MS : GITHUB_SYNC_INTERVAL_MS)
    },
    checked: (reviewId) => { lastChecks.set(reviewId, Date.now()) },
    missed: (reviewId) => { lastChecks.delete(reviewId) },
    listening: (reviewId, listening) => {
      if (listening) {
        listened.add(reviewId)
      } else {
        listened.delete(reviewId)
      }
    },
    lost: () => { listened.clear() },
  }
}
