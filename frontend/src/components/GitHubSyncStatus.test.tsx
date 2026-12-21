import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ConversationSync } from '../api/types'
import type { AutoReceiveStatus } from '../hooks/useAutoReceive'
import { setAutoSync, setReviewAutoSync } from '../settings/autoSync'
import { GitHubSyncStatus } from './GitHubSyncStatus'

function renderStatus(result: ConversationSync, unsentComments = 0, onReceive = vi.fn(), auto: AutoReceiveStatus = { phase: 'idle' }) {
  const fetchMock = vi.fn(() => Promise.resolve(Response.json(result)))
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <GitHubSyncStatus reviewId={3} headSha="abc" unsentComments={unsentComments} busy={false} onReceive={onReceive} auto={auto} />
    </QueryClientProvider>,
  )
  return fetchMock
}

describe('GitHubSyncStatus', () => {
  afterEach(() => {
    setAutoSync(true)
    window.localStorage.clear()
    vi.unstubAllGlobals()
  })

  it('syncs the conversation when shown and says when it last did', async () => {
    const fetchMock = renderStatus({ changes: 0, new_commits: false, state: 'OPEN' })

    expect(await screen.findByText(/^Comments synced with GitHub at/)).toHaveAttribute('title', expect.stringContaining('also when its tab or window is in the background'))
    expect(fetchMock).toHaveBeenCalledWith('/api/reviews/3/forge/sync', expect.objectContaining({ method: 'POST' }))
    expect(screen.queryByText(/New commits/)).not.toBeInTheDocument()
    expect(screen.queryByText(/only when you press Sync/)).not.toBeInTheDocument()
  })

  it('points to Sync when the pull request moved on', async () => {
    renderStatus({ changes: 1, new_commits: true, state: 'OPEN' })

    expect(await screen.findByText('New commits were pushed to this pull request. Use Sync to review them.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('offers the new commits without sending the comments not sent yet', async () => {
    const onReceive = vi.fn()
    renderStatus({ changes: 0, new_commits: true, state: 'OPEN' }, 2, onReceive)

    fireEvent.click(await screen.findByRole('button', { name: 'Get new commits without sending' }))

    expect(screen.getByText(/Sync brings them in and sends your 2 comments/)).toBeInTheDocument()
    expect(onReceive).toHaveBeenCalledOnce()
  })

  it('says when auto-sync is bringing the new commits in', async () => {
    renderStatus({ changes: 0, new_commits: true, state: 'OPEN' }, 2, vi.fn(), { phase: 'receiving' })

    expect(await screen.findByText(/Auto-sync is bringing them in without sending your comments/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Get new commits without sending' })).not.toBeInTheDocument()
  })

  it('says why auto-sync waits for the comment being written', async () => {
    renderStatus({ changes: 0, new_commits: true, state: 'OPEN' }, 0, vi.fn(), { phase: 'deferred' })

    expect(await screen.findByText(/Auto-sync brings them in once you finish the comment you are writing and close any open dialog/)).toBeInTheDocument()
  })

  it('says when auto-sync could not bring the new commits in, and still offers them by hand', async () => {
    renderStatus({ changes: 0, new_commits: true, state: 'OPEN' }, 1, vi.fn(), { phase: 'failed', error: 'GitHub is down' })

    expect(await screen.findByText(/Auto-sync could not bring them in \(GitHub is down\) and tries again later/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Get new commits without sending' })).toBeEnabled()
  })

  describe('with auto-sync off', () => {
    it('does not contact GitHub, says so and starts once it is on for this review', async () => {
      setAutoSync(false)
      const fetchMock = renderStatus({ changes: 0, new_commits: false, state: 'OPEN' }, 0, vi.fn(), { phase: 'off' })

      expect(screen.getByText(/New commits and comments come in only when you press Sync/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Get new commits without sending' })).not.toBeInTheDocument()
      await Promise.resolve()
      expect(fetchMock).not.toHaveBeenCalled()

      act(() => { setReviewAutoSync(3, true) })

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith('/api/reviews/3/forge/sync', expect.objectContaining({ method: 'POST' }))
      })
    })

    it('keeps the way to get new commits without sending the comments not sent yet', () => {
      setAutoSync(false)
      const onReceive = vi.fn()
      renderStatus({ changes: 0, new_commits: false, state: 'OPEN' }, 2, onReceive, { phase: 'off' })

      fireEvent.click(screen.getByRole('button', { name: 'Get new commits without sending' }))

      expect(onReceive).toHaveBeenCalledOnce()
    })
  })
})
