import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { UpdateJob, UpdateStatus } from '../api/types'
import { RESTART_SLOW_MS } from '../hooks/useBussolaRestart'
import { UpdateNotice } from './UpdateNotice'

const IDLE: UpdateJob = { state: 'idle', output: '', installed_version: null, error: null, started_at: null, finished_at: null }
const RUNNING: UpdateJob = { ...IDLE, state: 'running', output: 'Resolved 12 packages\n', started_at: '2026-12-14T09:00:00Z' }
const SUCCEEDED: UpdateJob = { ...RUNNING, state: 'succeeded', output: 'Resolved 12 packages\nInstalled bussola 0.5.0\n', installed_version: '0.5.0' }
const FAILED: UpdateJob = { ...RUNNING, state: 'failed', output: 'error: Failed to fetch https://pypi.org/simple/bussola/\n', error: 'The update command failed with exit code 2' }

const AVAILABLE: UpdateStatus = {
  enabled: true,
  current_version: '0.4.0',
  latest_version: '0.5.0',
  update_available: true,
  release_url: 'https://github.com/Spoki-App/bussola/releases/tag/v0.5.0',
  update_command: 'uv tool upgrade bussola',
  checked_at: '2026-12-14T08:00:00Z',
  install_method: 'uv',
  can_install: true,
  install_note: null,
  can_restart: true,
  job: IDLE,
}

type Handler = (body: unknown) => Response | Promise<Response>

class FakeServer {
  status: UpdateStatus
  readonly requests: { method: string; path: string; body: unknown }[] = []
  readonly handlers = new Map<string, Handler>()
  down = false

  constructor(status: UpdateStatus) {
    this.status = status
  }

  fetch = (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    this.requests.push({ method, path: url, body })
    if (this.down) {
      return Promise.reject(new TypeError('Failed to fetch'))
    }
    const handler = this.handlers.get(`${method} ${url}`)
    if (handler) {
      return Promise.resolve(handler(body))
    }
    return Promise.resolve(Response.json(this.status))
  }

  posted(path: string) {
    return this.requests.filter((request) => request.method === 'POST' && request.path === path)
  }
}

function renderNotice(status: UpdateStatus) {
  const server = new FakeServer(status)
  vi.stubGlobal('fetch', vi.fn(server.fetch))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <UpdateNotice />
    </QueryClientProvider>,
  )
  return { server, client, view }
}

const notice = () => screen.queryByRole('complementary', { name: 'bussola update' })

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('UpdateNotice', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  it('shows the new version and Update now, and keeps the details behind Read more', async () => {
    const { server } = renderNotice(AVAILABLE)

    expect(await screen.findByText('bussola 0.5.0 is available')).toBeInTheDocument()
    expect(server.requests[0]).toEqual({ method: 'GET', path: '/api/updates', body: undefined })
    expect(notice()).toHaveTextContent('bussola 0.5.0 is available (you have 0.4.0)')
    expect(screen.getByRole('button', { name: 'Read more' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: 'Update now' })).toBeEnabled()
    expect(screen.queryByText('uv tool upgrade bussola')).not.toBeInTheDocument()
    expect(server.requests.filter((request) => request.path === '/api/updates/notes')).toHaveLength(0)
  })

  it('shows the release notes, Update now and the terminal command under Read more', async () => {
    const { server } = renderNotice(AVAILABLE)
    server.handlers.set('GET /api/updates/notes', () =>
      Response.json([
        { version: '0.5.0', notes: '### Added\n\n- An update notice', url: 'https://github.com/Spoki-App/bussola/releases/tag/v0.5.0' },
        { version: '0.4.1', notes: '', url: 'https://github.com/Spoki-App/bussola/releases/tag/v0.4.1' },
      ]),
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Read more' }))

    const notes = await screen.findByRole('region', { name: 'Release notes' })
    expect(notes).toHaveTextContent('bussola 0.5.0Added An update notice')
    expect(screen.getByRole('link', { name: 'bussola 0.5.0' })).toHaveAttribute('href', AVAILABLE.release_url)
    expect(notes).toHaveTextContent('bussola 0.4.1No notes for this release.')
    expect(screen.getAllByRole('button', { name: 'Update now' })).toHaveLength(1)
    expect(notice()).toHaveTextContent('Or update from a terminal:uv tool upgrade bussolaCopy')
    expect(screen.getByText('uv tool upgrade bussola').closest('.update-notice-command-box')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    fireEvent.click(screen.getByRole('button', { name: 'Read more' }))

    expect(await screen.findByRole('region', { name: 'Release notes' })).toBeInTheDocument()
    expect(server.requests.filter((request) => request.path === '/api/updates/notes')).toHaveLength(1)
  })

  it('links to the release notes when they cannot be loaded', async () => {
    const { server } = renderNotice(AVAILABLE)
    server.handlers.set('GET /api/updates/notes', () => Response.json({ detail: 'Could not load the release notes: offline' }, { status: 502 }))

    fireEvent.click(await screen.findByRole('button', { name: 'Read more' }))

    expect(await screen.findByText(/The release notes could not be loaded/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Release notes on GitHub' })).toHaveAttribute('href', AVAILABLE.release_url)
    expect(screen.getByRole('button', { name: 'Update now' })).toBeEnabled()
  })

  it('shows the command in its own box when bussola cannot update itself', async () => {
    renderNotice({ ...AVAILABLE, can_install: false, install_method: 'checkout', install_note: 'bussola runs from the folder /src/bussola, so it is updated from there', update_command: 'git -C /src/bussola pull' })

    expect(await screen.findByText('git -C /src/bussola pull')).toBeInTheDocument()
    expect(screen.getByText('git -C /src/bussola pull').closest('.update-notice-command-box')).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Update now' })).not.toBeInTheDocument()
    expect(notice()).toHaveTextContent('Update from a terminal:git -C /src/bussola pullCopyThen restart bussola.')
    expect(notice()).toHaveTextContent('bussola cannot update itself here: bussola runs from the folder /src/bussola, so it is updated from there.')
  })

  it('copies the update command', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { server } = renderNotice(AVAILABLE)
    server.handlers.set('GET /api/updates/notes', () => Response.json([]))

    fireEvent.click(await screen.findByRole('button', { name: 'Read more' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Copy uv tool upgrade bussola' }))

    expect(writeText).toHaveBeenCalledWith('uv tool upgrade bussola')
    expect(await screen.findByText('Copied')).toBeInTheDocument()
  })

  it('runs the update, shows its progress and then offers to restart', async () => {
    const { server } = renderNotice(AVAILABLE)
    server.handlers.set('POST /api/updates/install', () => {
      server.status = { ...AVAILABLE, job: RUNNING }
      return Response.json(RUNNING)
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Update now' }))

    expect(await screen.findByText(/Updating bussola to 0\.5\.0/)).toBeInTheDocument()
    expect(screen.getByLabelText('Update output')).toHaveTextContent('Resolved 12 packages')
    expect(screen.getByLabelText('Update output')).not.toBeVisible()
    expect(screen.getByText('Output').closest('details')).not.toHaveAttribute('open')
    expect(server.posted('/api/updates/install')).toHaveLength(1)

    server.status = { ...AVAILABLE, job: SUCCEEDED }
    await tick(1000)

    expect(await screen.findByText('bussola 0.5.0 is installed.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Restart now' })).toBeEnabled()
    expect(screen.getByText('Output').closest('details')).not.toHaveAttribute('open')
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
  })

  it('shows why the update failed, its output, the command and Try again', async () => {
    const { server } = renderNotice({ ...AVAILABLE, job: FAILED })
    server.handlers.set('POST /api/updates/install', () => Response.json(RUNNING))

    expect(await screen.findByRole('alert')).toHaveTextContent('The update failed. The update command failed with exit code 2.')
    expect(screen.getByLabelText('Update output')).toHaveTextContent('error: Failed to fetch')
    expect(screen.getByLabelText('Update output')).toBeVisible()
    expect(notice()).toHaveTextContent('Or update by hand with:uv tool upgrade bussolaCopy')

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => { expect(server.posted('/api/updates/install')).toHaveLength(1) })
  })

  it('says why the server refused to start the update', async () => {
    const { server } = renderNotice(AVAILABLE)
    server.handlers.set('POST /api/updates/install', () => Response.json({ detail: 'Another bussola is installing an update' }, { status: 409 }))

    fireEvent.click(await screen.findByRole('button', { name: 'Update now' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Another bussola is installing an update')
  })

  it('warns before restarting, then waits for the new version and refreshes the page data without reloading it', async () => {
    const { server, client } = renderNotice({ ...AVAILABLE, job: SUCCEEDED })
    client.setQueryData(['repos'], [])
    server.handlers.set('POST /api/updates/restart', () => {
      server.down = true
      return Response.json({ restarting: true })
    })
    const draft = document.createElement('textarea')
    draft.value = 'Half a comment'
    document.body.append(draft)

    fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }))
    expect(notice()).toHaveTextContent('Restart bussola now? It stops for a few seconds. Reviews, approvals and saved comments are kept, and what you are writing stays on this page.')
    expect(server.posted('/api/updates/restart')).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    expect(await screen.findByText(/Restarting bussola/)).toBeInTheDocument()
    expect(server.posted('/api/updates/restart')[0]?.body).toEqual({ force: false })

    await tick(3000)
    expect(screen.getByText(/Restarting bussola/)).toBeInTheDocument()

    server.down = false
    server.status = { ...AVAILABLE, current_version: '0.5.0', latest_version: '0.5.0', update_available: false, job: IDLE }
    await tick(1000)

    expect(await screen.findByText('bussola 0.5.0 is running.')).toBeInTheDocument()
    expect(notice()).toHaveTextContent('Save what you are writing first: reloading clears it.')
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument()
    expect(client.getQueryState(['repos'])?.isInvalidated).toBe(true)
    expect(draft.value).toBe('Half a comment')
    draft.remove()

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => { expect(notice()).not.toBeInTheDocument() })
  })

  it('asks again before stopping a running AI action', async () => {
    const { server } = renderNotice({ ...AVAILABLE, job: SUCCEEDED })
    server.handlers.set('POST /api/updates/restart', (body) =>
      (body as { force: boolean }).force
        ? Response.json({ restarting: true })
        : Response.json({ detail: '1 AI action is running, and restarting stops it', code: 'restart_busy' }, { status: 409 }),
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('1 AI action is running, and restarting stops it. Wait for it to finish, or restart anyway.')
    fireEvent.click(screen.getByRole('button', { name: 'Restart anyway' }))

    expect(await screen.findByText(/Restarting bussola/)).toBeInTheDocument()
    expect(server.posted('/api/updates/restart').map((request) => request.body)).toEqual([{ force: false }, { force: true }])
  })

  it('goes back to the installed update when the restart is put off', async () => {
    const { server } = renderNotice({ ...AVAILABLE, job: SUCCEEDED })

    fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }))
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))

    expect(await screen.findByText('bussola 0.5.0 is installed.')).toBeInTheDocument()
    expect(server.posted('/api/updates/restart')).toHaveLength(0)
  })

  it('treats a restart answer lost to the shutdown as a restart, and says how to start bussola if it does not come back', async () => {
    const { server } = renderNotice({ ...AVAILABLE, job: SUCCEEDED })
    server.handlers.set('POST /api/updates/restart', () => {
      server.down = true
      return Promise.reject(new TypeError('Failed to fetch'))
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Restart now' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    expect(await screen.findByText(/Restarting bussola/)).toBeInTheDocument()

    await tick(RESTART_SLOW_MS)

    expect(notice()).toHaveTextContent('bussola has not come back yet. If it stopped, start it again with bussola serve')
  })

  it('cannot restart a bussola that was not started with bussola serve', async () => {
    renderNotice({ ...AVAILABLE, job: SUCCEEDED, can_restart: false })

    expect(await screen.findByRole('button', { name: 'Restart now' })).toBeDisabled()
    expect(notice()).toHaveTextContent('This bussola was not started with bussola serve, so restart it by hand.')
  })

  it.each([
    ['no update is available', { ...AVAILABLE, latest_version: '0.4.0', update_available: false, release_url: null, update_command: null }],
    ['the check is off', { ...AVAILABLE, enabled: false, latest_version: null, update_available: false, release_url: null, update_command: null }],
  ])('shows nothing when %s', async (_case, status) => {
    const { server } = renderNotice(status)

    await waitFor(() => { expect(server.requests).not.toHaveLength(0) })
    expect(notice()).not.toBeInTheDocument()
  })

  it('stays dismissed for that version only', async () => {
    const { view } = renderNotice(AVAILABLE)

    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }))

    expect(notice()).not.toBeInTheDocument()
    expect(window.localStorage.getItem('bussola.updateDismissed')).toBe('0.5.0')
    view.unmount()

    const again = renderNotice(AVAILABLE)
    await waitFor(() => { expect(again.server.requests).not.toHaveLength(0) })
    expect(notice()).not.toBeInTheDocument()
    again.view.unmount()

    renderNotice({ ...AVAILABLE, latest_version: '0.6.0', release_url: 'https://github.com/Spoki-App/bussola/releases/tag/v0.6.0' })
    expect(await screen.findByText('bussola 0.6.0 is available')).toBeInTheDocument()
  })

  it('hides in every open tab when dismissed in another', async () => {
    renderNotice(AVAILABLE)
    await screen.findByText('bussola 0.5.0 is available')

    window.localStorage.setItem('bussola.updateDismissed', '0.5.0')
    window.dispatchEvent(new StorageEvent('storage', { key: 'bussola.updateDismissed' }))

    await waitFor(() => { expect(notice()).not.toBeInTheDocument() })
  })

  it('keeps showing an update in progress even when its version was dismissed', async () => {
    window.localStorage.setItem('bussola.updateDismissed', '0.5.0')

    renderNotice({ ...AVAILABLE, job: RUNNING })

    expect(await screen.findByText(/Updating bussola/)).toBeInTheDocument()
  })
})
