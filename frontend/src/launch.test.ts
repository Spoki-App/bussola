import { afterEach, describe, expect, it, vi } from 'vitest'

import { followLaunches, launchedPath, type LaunchQueue } from './launch'
import { navigate } from './navigation'
import { setDisplayMode } from './test/matchMedia'

const HOME = { origin: 'http://127.0.0.1:8765', pathname: '/', search: '', hash: '' }
const PULL = 'http://127.0.0.1:8765/github.com/acme/shop/pull/42?path=src%2Fcart.py&line=12&token=secret'

function launchWith(targetURL: string | null, signIn: (token: string) => Promise<void> = () => Promise.resolve()) {
  let consumer: ((params: { targetURL?: string | null }) => void) | undefined
  const queue: LaunchQueue = { setConsumer: (next) => { consumer = next } }
  followLaunches(queue, signIn)
  consumer?.({ targetURL })
}

describe('launchedPath', () => {
  it('keeps the address of the link without the token', () => {
    expect(launchedPath(PULL, HOME)).toBe('/github.com/acme/shop/pull/42?path=src%2Fcart.py&line=12')
  })

  it('ignores the launch that loaded the page itself', () => {
    const current = { ...HOME, pathname: '/github.com/acme/shop/pull/42', search: '?path=src%2Fcart.py&line=12' }

    expect(launchedPath(PULL, current)).toBeNull()
  })

  it('ignores an address on another origin', () => {
    expect(launchedPath('https://example.com/github.com/acme/shop/pull/42', HOME)).toBeNull()
  })
})

describe('followLaunches', () => {
  afterEach(() => {
    setDisplayMode('browser')
    navigate('/', { replace: true })
    vi.restoreAllMocks()
  })

  it('opens the link in this window, where the tabs are in the top bar', async () => {
    launchWith(new URL('/reviews/7?token=secret', window.location.origin).href)

    await vi.waitFor(() => { expect(window.location.pathname).toBe('/reviews/7') })
    expect(window.location.search).toBe('')
  })

  it('signs this window in with the token of the link before opening it, so a window signed out by a restart works again', async () => {
    const steps: string[] = []
    const signIn = (token: string) => {
      steps.push(`sign in with ${token} on ${window.location.pathname}`)
      return Promise.resolve()
    }

    launchWith(new URL('/reviews/7?token=secret', window.location.origin).href, signIn)

    await vi.waitFor(() => { expect(window.location.pathname).toBe('/reviews/7') })
    expect(steps).toEqual(['sign in with secret on /'])
  })

  it('signs in even when the link is the page already shown', async () => {
    const signIn = vi.fn(() => Promise.resolve())
    const before = window.history.length

    launchWith(`${window.location.href}?token=secret`, signIn)

    await vi.waitFor(() => { expect(signIn).toHaveBeenCalledWith('secret') })
    expect(window.history.length).toBe(before)
  })

  it('never sends the token of a link to another origin', () => {
    const signIn = vi.fn(() => Promise.resolve())

    launchWith('https://example.com/reviews/7?token=secret', signIn)

    expect(signIn).not.toHaveBeenCalled()
  })

  it('opens the link in a new tab of the window, where Chrome shows its own tab strip', () => {
    setDisplayMode('tabbed')
    const open = vi.spyOn(window, 'open').mockReturnValue(null)

    launchWith(new URL('/reviews/7', window.location.origin).href)

    expect(open).toHaveBeenCalledWith('/reviews/7', '_blank', 'noopener')
    expect(window.location.pathname).toBe('/')
  })

  it('does nothing for a launch without an address or for the page already shown', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const before = window.history.length

    launchWith(null)
    launchWith(window.location.href)

    expect(open).not.toHaveBeenCalled()
    expect(window.history.length).toBe(before)
  })

  it('does nothing where the browser has no launch queue', () => {
    expect(() => { followLaunches(undefined) }).not.toThrow()
  })
})
