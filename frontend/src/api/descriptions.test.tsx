import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import { memo } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Unit } from './types'
import { describeKey, usePendingDescribeCalls } from './descriptions'

function unit(id: number): Unit {
  return {
    id,
    revision_id: 1,
    path: 'app.py',
    old_path: null,
    module: null,
    kind: 'function',
    qualified_name: `f${String(id)}`,
    state: 'new',
    change_type: 'added',
    base_changed: false,
    approval_id: null,
    row_approvable: true,
    rows_total: 0,
    rows_approved: 0,
    binary: false,
    image: false,
    todo: true,
    action: 'approve',
    open_threads: 0,
    head_start: 1,
    head_end: 2,
  }
}

const renders = new Map<number, number>()

const PendingCalls = memo(function PendingCalls({ unitId }: { unitId: number }) {
  const calls = usePendingDescribeCalls(1, unit(unitId))
  renders.set(unitId, (renders.get(unitId) ?? 0) + 1)
  return <p data-testid={`calls-${String(unitId)}`}>{calls.join(',')}</p>
})

function Describer({ unitId, onReady }: { unitId: number; onReady: (describe: (callId: string) => void) => void }) {
  const describe = useMutation<never, Error, { call_id: string }>({ mutationKey: describeKey(1, unit(unitId)), mutationFn: () => new Promise(() => undefined) })
  onReady((callId) => { describe.mutate({ call_id: callId }) })
  return null
}

function Busy({ tick }: { tick: number }) {
  useMutation({ mutationFn: () => Promise.resolve(tick) })
  return null
}

describe('usePendingDescribeCalls', () => {
  afterEach(() => {
    renders.clear()
    vi.unstubAllGlobals()
  })

  it('watches the mutations once for all units, lists the running calls of each and wakes only the units whose calls change', () => {
    const client = new QueryClient()
    const watch = vi.spyOn(client.getMutationCache(), 'subscribe')
    let describeSecond: (callId: string) => void = () => undefined
    const page = (tick: number) => (
      <QueryClientProvider client={client}>
        {Array.from({ length: 50 }, (_, index) => <PendingCalls key={index} unitId={index} />)}
        <Describer unitId={2} onReady={(describe) => { describeSecond = describe }} />
        {Array.from({ length: 50 }, (_, index) => <Busy key={index} tick={tick} />)}
      </QueryClientProvider>
    )
    const { rerender } = render(page(0))
    expect(watch).toHaveBeenCalledTimes(1)
    renders.clear()

    for (let tick = 1; tick <= 5; tick += 1) {
      rerender(page(tick))
    }
    expect(renders.size).toBe(0)

    act(() => { describeSecond('call-1') })

    expect(screen.getByTestId('calls-2')).toHaveTextContent('call-1')
    expect(screen.getByTestId('calls-1')).toHaveTextContent('')
    expect([...renders.keys()]).toEqual([2])
  })
})
