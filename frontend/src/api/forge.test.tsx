import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { GITHUB_SYNC_INTERVAL_MS, useGitHubSync } from './forge'

function Sync() {
  useGitHubSync(3, 'abc')
  return null
}

function hideDocument() {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('useGitHubSync', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps syncing with GitHub while the document is hidden', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ changes: 0, new_commits: false, state: 'OPEN' })))
    vi.stubGlobal('fetch', fetchMock)
    const syncs = () => fetchMock.mock.calls.filter((call: unknown[]) => call[0] === '/api/reviews/3/forge/sync').length
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <Sync />
      </QueryClientProvider>,
    )
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(syncs()).toBe(1)

    act(() => { hideDocument() })
    expect(document.visibilityState).toBe('hidden')
    await act(async () => { await vi.advanceTimersByTimeAsync(GITHUB_SYNC_INTERVAL_MS) })
    expect(syncs()).toBe(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(GITHUB_SYNC_INTERVAL_MS) })
    expect(syncs()).toBe(3)
  })
})
