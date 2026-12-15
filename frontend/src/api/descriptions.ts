import { useMutation, useMutationState, useQuery, useQueryClient, type MutationCache, type QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

import { getJson, postJson } from './client'
import type { RateImpactResult, Unit, UnitDescription } from './types'

const RATING_POLL_MS = 2000

export const descriptionsKey = (reviewId: number, revisionId?: number) => ['descriptions', reviewId, ...(revisionId === undefined ? [] : [revisionId])] as const

interface AiCall {
  target: string
  call_id: string
}

interface DescribeRequest extends AiCall {
  regenerate: boolean
}

function unitPath(reviewId: number, unit: Unit) {
  return `/reviews/${String(reviewId)}/units/${String(unit.id)}/description`
}

function descriptionsQuery(reviewId: number, revisionId: number) {
  return {
    queryKey: descriptionsKey(reviewId, revisionId),
    queryFn: ({ signal }: { signal: AbortSignal }) => getJson<UnitDescription[]>(`/reviews/${String(reviewId)}/descriptions?revision_id=${String(revisionId)}`, signal),
    retry: false,
  }
}

export function useDescriptions(reviewId: number, revisionId: number | undefined, poll: boolean) {
  return useQuery({ ...descriptionsQuery(reviewId, revisionId ?? 0), enabled: revisionId !== undefined, refetchInterval: poll ? RATING_POLL_MS : false })
}

const descriptionsByUnit = new WeakMap<UnitDescription[], Map<number, UnitDescription>>()

export function descriptionOf(descriptions: UnitDescription[], unitId: number): UnitDescription | null {
  let byUnit = descriptionsByUnit.get(descriptions)
  if (!byUnit) {
    byUnit = new Map(descriptions.map((description) => [description.unit_id, description]))
    descriptionsByUnit.set(descriptions, byUnit)
  }
  return byUnit.get(unitId) ?? null
}

export function useUnitDescription(reviewId: number, unit: Unit) {
  return useQuery({
    ...descriptionsQuery(reviewId, unit.revision_id),
    select: (descriptions) => descriptionOf(descriptions, unit.id),
  })
}

export const describeKey = (reviewId: number, unit: Unit) => ['describe', reviewId, unit.id] as const

export function useDescribeUnit(reviewId: number, unit: Unit) {
  const client = useQueryClient()
  return useMutation({
    mutationKey: describeKey(reviewId, unit),
    mutationFn: (request: DescribeRequest) => postJson<UnitDescription>(unitPath(reviewId, unit), request),
    onSuccess: (described) => {
      const queryKey = descriptionsKey(reviewId, unit.revision_id)
      client.setQueryData<UnitDescription[]>(queryKey, (descriptions) =>
        descriptions && [...descriptions.filter((description) => description.unit_id !== described.unit_id), described],
      )
      return client.invalidateQueries({ queryKey })
    },
  })
}

interface PendingDescribeCalls {
  subscribe: (listener: () => void) => () => void
  of: (reviewId: number, unitId: number) => string[]
}

const NO_CALLS: string[] = []
const pendingDescribeStores = new WeakMap<QueryClient, PendingDescribeCalls>()

function callsKey(reviewId: number, unitId: number): string {
  return `${String(reviewId)}:${String(unitId)}`
}

function sameCalls(first: string[], second: string[]): boolean {
  return first.length === second.length && first.every((callId, index) => callId === second[index])
}

function describeCallsIn(cache: MutationCache, previous: ReadonlyMap<string, string[]>): Map<string, string[]> {
  const calls = new Map<string, string[]>()
  for (const mutation of cache.findAll({ mutationKey: ['describe'], status: 'pending' })) {
    const [, reviewId, unitId] = mutation.options.mutationKey as ReturnType<typeof describeKey>
    const key = callsKey(reviewId, unitId)
    calls.set(key, [...(calls.get(key) ?? []), (mutation.state.variables as DescribeRequest).call_id])
  }
  for (const [key, callIds] of calls) {
    const kept = previous.get(key)
    if (kept && sameCalls(kept, callIds)) {
      calls.set(key, kept)
    }
  }
  return calls
}

function createPendingDescribeCalls(cache: MutationCache): PendingDescribeCalls {
  let calls = new Map<string, string[]>()
  const listeners = new Set<() => void>()
  let stopWatching: () => void = () => undefined
  const refresh = () => {
    const next = describeCallsIn(cache, calls)
    const changed = next.size !== calls.size || [...next].some(([key, callIds]) => calls.get(key) !== callIds)
    calls = next
    return changed
  }
  return {
    subscribe: (listener) => {
      if (listeners.size === 0) {
        refresh()
        stopWatching = cache.subscribe(() => {
          if (refresh()) {
            listeners.forEach((notify) => { notify() })
          }
        })
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          stopWatching()
        }
      }
    },
    of: (reviewId, unitId) => {
      if (listeners.size === 0) {
        refresh()
      }
      return calls.get(callsKey(reviewId, unitId)) ?? NO_CALLS
    },
  }
}

function pendingDescribeCalls(client: QueryClient): PendingDescribeCalls {
  let store = pendingDescribeStores.get(client)
  if (!store) {
    store = createPendingDescribeCalls(client.getMutationCache())
    pendingDescribeStores.set(client, store)
  }
  return store
}

export function usePendingDescribeCalls(reviewId: number, unit: Unit): string[] {
  const store = pendingDescribeCalls(useQueryClient())
  return useSyncExternalStore(store.subscribe, () => store.of(reviewId, unit.id))
}

const rateKey = (reviewId: number) => ['rate-impact', reviewId] as const

export function useRateUnits(reviewId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationKey: rateKey(reviewId),
    mutationFn: (request: AiCall) => postJson<RateImpactResult>(`/reviews/${String(reviewId)}/impact`, request),
    onSettled: () => client.invalidateQueries({ queryKey: descriptionsKey(reviewId) }),
  })
}

export function usePendingRateCalls(reviewId: number): string[] {
  return useMutationState({
    filters: { mutationKey: rateKey(reviewId), status: 'pending' },
    select: (mutation) => (mutation.state.variables as AiCall).call_id,
  })
}
