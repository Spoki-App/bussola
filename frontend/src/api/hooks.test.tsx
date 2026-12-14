import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useApprove, useUnits } from './hooks'

function Units({ onApprove }: { onApprove: (approve: () => void) => void }) {
  const units = useUnits(3, 2, 'todo')
  const approve = useApprove(3)
  onApprove(() => { approve.mutate({ unit_id: 7 }) })
  return <p data-testid="units">{units.data?.map((unit) => unit.qualified_name).join(',') ?? 'loading'}</p>
}

describe('useApprove', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('loads the units again after approving even when they were still loading, so the approved unit leaves the list', async () => {
    let approved = false
    const answers: (() => void)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url === '/api/reviews/3/approvals') {
          approved = true
          return Promise.resolve(Response.json({}, { status: 201 }))
        }
        const names = approved ? [] : [{ id: 7, qualified_name: 'total' }]
        return new Promise<Response>((resolve) => { answers.push(() => { resolve(Response.json(names)) }) })
      }),
    )
    let approve = () => undefined as unknown
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Units onApprove={(run) => { approve = run }} />
      </QueryClientProvider>,
    )
    await waitFor(() => { expect(answers).toHaveLength(1) })

    act(() => { approve() })
    await waitFor(() => { expect(approved).toBe(true) })

    await waitFor(() => {
      answers.splice(0).forEach((answer) => { answer() })
      expect(screen.getByTestId('units')).toHaveTextContent(/^$/)
    })
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})
