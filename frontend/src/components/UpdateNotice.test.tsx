import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UpdateStatus } from '../api/types'
import { UpdateNotice } from './UpdateNotice'

const AVAILABLE: UpdateStatus = {
  enabled: true,
  current_version: '0.4.0',
  latest_version: '0.5.0',
  update_available: true,
  release_url: 'https://github.com/Spoki-App/bussola/releases/tag/v0.5.0',
  update_command: 'uv tool upgrade bussola',
  checked_at: '2026-12-14T08:00:00Z',
}

function renderNotice(status: UpdateStatus) {
  const fetchMock = vi.fn(() => Promise.resolve(Response.json(status)))
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <UpdateNotice />
    </QueryClientProvider>,
  )
  return { fetchMock, view }
}

describe('UpdateNotice', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  it('shows the new version, the release notes and the command to update', async () => {
    const { fetchMock } = renderNotice(AVAILABLE)

    const notice = await screen.findByRole('complementary', { name: 'Update available' })
    expect(fetchMock).toHaveBeenCalledWith('/api/updates', expect.objectContaining({ method: 'GET' }))
    expect(notice).toHaveTextContent('bussola 0.5.0 is available (you have 0.4.0)')
    expect(screen.getByRole('link', { name: 'Release notes' })).toHaveAttribute('href', AVAILABLE.release_url)
    expect(screen.getByText('uv tool upgrade bussola').tagName).toBe('CODE')
  })

  it('copies the update command', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    renderNotice(AVAILABLE)

    fireEvent.click(await screen.findByRole('button', { name: 'Copy uv tool upgrade bussola' }))

    expect(writeText).toHaveBeenCalledWith('uv tool upgrade bussola')
    expect(await screen.findByText('Copied')).toBeInTheDocument()
  })

  it.each([
    ['no update is available', { ...AVAILABLE, latest_version: '0.4.0', update_available: false, release_url: null, update_command: null }],
    ['the check is off', { ...AVAILABLE, enabled: false, latest_version: null, update_available: false, release_url: null, update_command: null }],
  ])('shows nothing when %s', async (_case, status) => {
    const { fetchMock } = renderNotice(status)

    await waitFor(() => { expect(fetchMock).toHaveBeenCalled() })
    expect(screen.queryByRole('complementary', { name: 'Update available' })).not.toBeInTheDocument()
  })

  it('stays dismissed for that version only', async () => {
    const { view } = renderNotice(AVAILABLE)

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))

    expect(screen.queryByRole('complementary', { name: 'Update available' })).not.toBeInTheDocument()
    expect(window.localStorage.getItem('bussola.updateDismissed')).toBe('0.5.0')
    view.unmount()

    const again = renderNotice(AVAILABLE)
    await waitFor(() => { expect(again.fetchMock).toHaveBeenCalled() })
    expect(screen.queryByRole('complementary', { name: 'Update available' })).not.toBeInTheDocument()
    again.view.unmount()

    renderNotice({ ...AVAILABLE, latest_version: '0.6.0', release_url: 'https://github.com/Spoki-App/bussola/releases/tag/v0.6.0' })
    expect(await screen.findByText('bussola 0.6.0 is available')).toBeInTheDocument()
  })

  it('hides in every open tab when dismissed in another', async () => {
    renderNotice(AVAILABLE)
    await screen.findByRole('complementary', { name: 'Update available' })

    window.localStorage.setItem('bussola.updateDismissed', '0.5.0')
    window.dispatchEvent(new StorageEvent('storage', { key: 'bussola.updateDismissed' }))

    await waitFor(() => { expect(screen.queryByRole('complementary', { name: 'Update available' })).not.toBeInTheDocument() })
  })
})
