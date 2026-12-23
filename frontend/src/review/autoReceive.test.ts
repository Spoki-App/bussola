import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  AUTO_RECEIVE_CHANNEL,
  AUTO_RECEIVE_DONE_MS,
  AUTO_RECEIVE_GAP_MS,
  AUTO_RECEIVE_LEASE_MS,
  AUTO_RECEIVE_MAX_RETRY_MS,
  AUTO_RECEIVE_RETRY_MS,
  announceReceived,
  claimLease,
  createAutoReceiveGate,
  finishLease,
  followReceived,
  holdLease,
  leaseKey,
  leaseWaitMs,
  parseReceivedNotice,
  retryDelay,
} from './autoReceive'

describe('retryDelay', () => {
  it('doubles from a minute and stops at thirty minutes', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(retryDelay)).toEqual([
      AUTO_RECEIVE_RETRY_MS,
      2 * AUTO_RECEIVE_RETRY_MS,
      4 * AUTO_RECEIVE_RETRY_MS,
      8 * AUTO_RECEIVE_RETRY_MS,
      16 * AUTO_RECEIVE_RETRY_MS,
      AUTO_RECEIVE_MAX_RETRY_MS,
      AUTO_RECEIVE_MAX_RETRY_MS,
      AUTO_RECEIVE_MAX_RETRY_MS,
    ])
  })
})

describe('createAutoReceiveGate', () => {
  it('lets a first attempt through, then waits a short gap before the same head is tried again', () => {
    const gate = createAutoReceiveGate()
    expect(gate.waitMs(3, 'a', 0)).toBe(0)

    gate.started(3, 'a', 1000)

    expect(gate.waitMs(3, 'a', 1000)).toBe(AUTO_RECEIVE_GAP_MS)
    expect(gate.waitMs(3, 'a', 1000 + AUTO_RECEIVE_GAP_MS)).toBe(0)
    expect(gate.waitMs(4, 'a', 1000)).toBe(0)
  })

  it('backs off longer after each failure on the same head and starts over on a new head', () => {
    const gate = createAutoReceiveGate()
    gate.started(3, 'a', 0)
    gate.failed(3, 'a', 0)
    expect(gate.waitMs(3, 'a', 0)).toBe(AUTO_RECEIVE_RETRY_MS)

    gate.started(3, 'a', AUTO_RECEIVE_RETRY_MS)
    gate.failed(3, 'a', AUTO_RECEIVE_RETRY_MS)
    expect(gate.waitMs(3, 'a', AUTO_RECEIVE_RETRY_MS)).toBe(2 * AUTO_RECEIVE_RETRY_MS)

    expect(gate.waitMs(3, 'b', AUTO_RECEIVE_RETRY_MS)).toBe(0)
    gate.started(3, 'b', AUTO_RECEIVE_RETRY_MS)
    gate.failed(3, 'b', AUTO_RECEIVE_RETRY_MS)
    expect(gate.waitMs(3, 'b', AUTO_RECEIVE_RETRY_MS)).toBe(AUTO_RECEIVE_RETRY_MS)

    gate.reset()
    expect(gate.waitMs(3, 'b', AUTO_RECEIVE_RETRY_MS)).toBe(0)
  })
})

describe('the lease shared by the windows', () => {
  afterEach(() => {
    window.localStorage.clear()
  })

  it('lets one window bring in the commits of a head while the others wait', () => {
    expect(claimLease(3, 'a', 'one', 0)).toBe(true)

    expect(claimLease(3, 'a', 'two', 10)).toBe(false)
    expect(leaseWaitMs(3, 'a', 'two', 10)).toBe(AUTO_RECEIVE_LEASE_MS - 10)
    expect(leaseWaitMs(3, 'a', 'one', 10)).toBe(0)
    expect(claimLease(4, 'a', 'two', 10)).toBe(true)
  })

  it('takes over a lease left by a window that went away', () => {
    claimLease(3, 'a', 'one', 0)

    expect(claimLease(3, 'a', 'two', AUTO_RECEIVE_LEASE_MS)).toBe(true)
    expect(JSON.parse(window.localStorage.getItem(leaseKey(3)) ?? '{}')).toMatchObject({ owner: 'two', headSha: 'a', done: false })
  })

  it('keeps others off the same head for a while after it is done, but not off a newer head', () => {
    claimLease(3, 'a', 'one', 0)
    finishLease(3, 'a', 'one', 100)

    expect(leaseWaitMs(3, 'a', 'two', 100)).toBe(AUTO_RECEIVE_DONE_MS)
    expect(leaseWaitMs(3, 'b', 'two', 100)).toBe(0)
    expect(claimLease(3, 'a', 'two', 100 + AUTO_RECEIVE_DONE_MS)).toBe(true)
  })

  it('does not finish a lease another window took over', () => {
    claimLease(3, 'a', 'two', 0)
    finishLease(3, 'a', 'one', 10)

    expect(JSON.parse(window.localStorage.getItem(leaseKey(3)) ?? '{}')).toMatchObject({ owner: 'two', done: false })
  })

  it('keeps the other windows waiting while it is held, and frees them when it is released', () => {
    vi.useFakeTimers()
    const waits = () => leaseWaitMs(3, 'b', 'two', Date.now()) > 0
    const release = holdLease(3, 'a', 'one')
    expect(waits()).toBe(true)

    vi.advanceTimersByTime(3 * AUTO_RECEIVE_LEASE_MS)
    expect(waits()).toBe(true)

    release()
    expect(waits()).toBe(false)
    vi.useRealTimers()
  })

  it('ignores a damaged lease', () => {
    window.localStorage.setItem(leaseKey(3), '{"owner": 1}')

    expect(claimLease(3, 'a', 'one', 0)).toBe(true)
  })
})

describe('received notices', () => {
  it('reads only well formed notices', () => {
    expect(parseReceivedNotice({ reviewId: 3, source: 'w' })).toEqual({ reviewId: 3, source: 'w' })
    expect(parseReceivedNotice({ reviewId: '3', source: 'w' })).toBeNull()
    expect(parseReceivedNotice('nothing')).toBeNull()
  })

  it('tells the other windows that a review got new commits', async () => {
    const heard = vi.fn()
    const stop = followReceived(heard)
    const stranger = new BroadcastChannel(AUTO_RECEIVE_CHANNEL)

    announceReceived({ reviewId: 3, source: 'elsewhere' })
    stranger.postMessage({ junk: true })

    await vi.waitFor(() => {
      expect(heard).toHaveBeenCalledWith({ reviewId: 3, source: 'elsewhere' })
    })
    stop()
    stranger.close()
    expect(heard).toHaveBeenCalledOnce()
  })
})
