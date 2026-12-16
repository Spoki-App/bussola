import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getJson } from '../api/client'
import { resetSession } from '../api/session'
import { navigate } from '../navigation'
import { SESSION_CHECK_MS, SignedOutNotice } from './SignedOutNotice'

const SIGNED_OUT = { detail: 'Missing or invalid session token', code: 'invalid_token' }

let server: 'signed-out' | 'signed-in' | 'stopped' = 'signed-out'

function answer(url: string): Promise<Response> {
  if (server === 'stopped') {
    return Promise.reject(new TypeError('Failed to fetch'))
  }
  if (server === 'signed-out') {
    return Promise.resolve(Response.json(SIGNED_OUT, { status: 403 }))
  }
  return Promise.resolve(Response.json(url.endsWith('/repos') ? [{ name: 'shop' }] : { status: 'ok', app: 'bussola' }))
}

function Repos() {
  const repos = useQuery({ queryKey: ['repos'], queryFn: () => getJson<{ name: string }[]>('/repos'), retry: false })
  return <p>{repos.data ? `Repos: ${repos.data.map((repo) => repo.name).join(', ')}` : 'No repos'}</p>
}

const DEFAULT_ADDRESS = { host: '127.0.0.1:8765', port: '8765' }

function renderPage(address = DEFAULT_ADDRESS, client = new QueryClient()) {
  render(
    <QueryClientProvider client={client}>
      <SignedOutNotice address={address} />
      <Repos />
    </QueryClientProvider>,
  )
}

describe('SignedOutNotice', () => {
  beforeEach(() => {
    server = 'signed-out'
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.stubGlobal('fetch', vi.fn(answer))
  })

  afterEach(() => {
    act(() => { navigate('/', { replace: true }) })
    vi.useRealTimers()
    vi.unstubAllGlobals()
    resetSession()
  })

  it('stays hidden while the window is signed in', async () => {
    server = 'signed-in'
    renderPage()

    expect(await screen.findByText('Repos: shop')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('tells someone who came from a link to open it again, before the steps that need a terminal', async () => {
    renderPage()

    const notice = await screen.findByRole('alert')
    const steps = within(notice).getAllByRole('listitem').map((step) => step.textContent)
    expect(notice).toHaveTextContent('This window is signed out of bussola')
    expect(notice).toHaveTextContent('bussola is running, but this browser does not have its current session')
    expect(steps[0]).toContain('Opened bussola from a pull request link? Open that link again')
    expect(steps[0]).toContain('starts first if it is not running. No terminal is needed.')
    expect(steps[1]).toContain('Started it with bussola serve? Open the link it printed, in this browser')
    expect(steps[2]).toContain('Run bussola open-link bussola:// in a terminal')
    expect(screen.getByRole('link', { name: 'open the bussola home page from a link' })).toHaveAttribute('href', 'bussola://')
  })

  it('offers the pull request of the open review again, as a bussola link', async () => {
    const client = new QueryClient()
    client.setQueryData(['review', 7], { id: 7, pull_request: { number: 42, url: 'https://github.com/acme/shop/pull/42' } })
    act(() => { navigate('/reviews/7') })
    renderPage(DEFAULT_ADDRESS, client)

    await screen.findByRole('alert')

    expect(screen.getByRole('link', { name: 'open acme/shop#42 again' })).toHaveAttribute('href', 'bussola://github.com/acme/shop/pull/42')
  })

  it('offers the pull request of the address while it is being opened', async () => {
    act(() => { navigate('/github.com/acme/shop/pull/42/files') })
    renderPage()

    await screen.findByRole('alert')

    expect(screen.getByRole('link', { name: 'open acme/shop#42 again' })).toHaveAttribute('href', 'bussola://github.com/acme/shop/pull/42')
  })

  it('offers no pull request where none is known', async () => {
    act(() => { navigate('/reviews/8') })
    renderPage()

    await screen.findByRole('alert')

    expect(screen.queryByRole('link', { name: /again$/ })).toBeNull()
  })

  it('says how to start bussola when it is not running, first by opening the link again', async () => {
    renderPage()
    await screen.findByRole('alert')
    server = 'stopped'

    await act(() => vi.advanceTimersByTimeAsync(SESSION_CHECK_MS))

    const notice = screen.getByRole('alert')
    const steps = within(notice).getAllByRole('listitem').map((step) => step.textContent)
    expect(notice).toHaveTextContent('bussola is not running at 127.0.0.1:8765')
    expect(steps[0]).toContain('Open that link again')
    expect(steps[1]).toContain('Started it with bussola serve? Run it again and open the link it prints')
  })

  it('names the port of a server started on another one', async () => {
    renderPage({ host: '127.0.0.1:9000', port: '9000' })

    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Started it with bussola serve --port 9000? Open the link it printed')
    expect(notice).toHaveTextContent('It starts with http://127.0.0.1:9000/?token=.')
  })

  it('goes away and loads the page again once the browser is signed in elsewhere', async () => {
    renderPage()
    await screen.findByRole('alert')
    expect(screen.getByText('No repos')).toBeInTheDocument()
    server = 'signed-in'

    await act(() => vi.advanceTimersByTimeAsync(SESSION_CHECK_MS))

    expect(await screen.findByText('Repos: shop')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
