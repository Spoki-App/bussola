import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getJson } from '../api/client'
import { resetSession } from '../api/session'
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

function renderPage(address = DEFAULT_ADDRESS) {
  render(
    <QueryClientProvider client={new QueryClient()}>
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

  it('tells how to sign in again, including without the output of bussola serve', async () => {
    renderPage()

    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('This window is signed out of bussola')
    expect(notice).toHaveTextContent('bussola is running, but this browser does not have its current session')
    expect(notice).toHaveTextContent('Open the link printed by bussola serve in this browser')
    expect(notice).toHaveTextContent('Run bussola open-link bussola:// in a terminal')
    expect(screen.getByRole('link', { name: 'open bussola from a link' })).toHaveAttribute('href', 'bussola://')
  })

  it('says how to start bussola when it is not running', async () => {
    renderPage()
    await screen.findByRole('alert')
    server = 'stopped'

    await act(() => vi.advanceTimersByTimeAsync(SESSION_CHECK_MS))

    const notice = screen.getByRole('alert')
    expect(notice).toHaveTextContent('bussola is not running at 127.0.0.1:8765')
    expect(notice).toHaveTextContent('Start it in a terminal with bussola serve and open the link it prints')
    expect(notice).toHaveTextContent('starts it first if it is not running')
  })

  it('names the port of a server started on another one', async () => {
    renderPage({ host: '127.0.0.1:9000', port: '9000' })

    const notice = await screen.findByRole('alert')
    expect(notice).toHaveTextContent('Open the link printed by bussola serve --port 9000 in this browser')
    expect(notice).toHaveTextContent('It starts with http://127.0.0.1:9000/?token=.')
    expect(screen.queryByRole('link', { name: 'open bussola from a link' })).toBeNull()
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
