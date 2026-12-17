import { useSyncExternalStore } from 'react'

import { isRecord, readStored, readStoredJson, writeStored } from './storage'

export const AUTO_SYNC_KEY = 'bussola.autoSync'
export const REVIEW_AUTO_SYNC_KEY = 'bussola.autoSync.reviews'

interface AutoSyncChoices {
  byDefault: boolean
  reviews: ReadonlyMap<number, boolean>
}

const listeners = new Set<() => void>()
let current: AutoSyncChoices | undefined

function loadChoices(): AutoSyncChoices {
  const stored = readStoredJson(REVIEW_AUTO_SYNC_KEY)
  const reviews = Object.entries(isRecord(stored) ? stored : {}).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean')
  return { byDefault: readStored(AUTO_SYNC_KEY) !== 'false', reviews: new Map(reviews.map(([id, enabled]) => [Number(id), enabled])) }
}

function choices(): AutoSyncChoices {
  current ??= loadChoices()
  return current
}

function reload(): void {
  current = loadChoices()
  for (const listener of listeners) {
    listener()
  }
}

export function autoSyncEnabled(reviewId?: number): boolean {
  const { byDefault, reviews } = choices()
  return (reviewId === undefined ? undefined : reviews.get(reviewId)) ?? byDefault
}

export function setAutoSync(enabled: boolean): void {
  writeStored(AUTO_SYNC_KEY, String(enabled))
  reload()
}

export function setReviewAutoSync(reviewId: number, enabled: boolean): void {
  const { byDefault, reviews } = loadChoices()
  const next = new Map(reviews)
  if (enabled === byDefault) {
    next.delete(reviewId)
  } else {
    next.set(reviewId, enabled)
  }
  writeStored(REVIEW_AUTO_SYNC_KEY, JSON.stringify(Object.fromEntries(next)))
  reload()
}

export function syncAutoSync(): void {
  reload()
  window.addEventListener('storage', (event) => {
    if (event.key === AUTO_SYNC_KEY || event.key === REVIEW_AUTO_SYNC_KEY || event.key === null) {
      reload()
    }
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useAutoSync(reviewId?: number): boolean {
  return useSyncExternalStore(subscribe, () => autoSyncEnabled(reviewId))
}

export function useAutoSyncedReviews(reviewIds: number[]): number[] {
  useSyncExternalStore(subscribe, choices)
  return reviewIds.filter((reviewId) => autoSyncEnabled(reviewId))
}
