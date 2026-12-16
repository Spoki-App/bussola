import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeEventSource } from '../test/eventSource'
import { RECONNECT_MS, followPullEvents, parseNotice, type PullNotice } from './pullEvents'

describe('notices from the server', () => {
  it('reads the notices it knows and ignores the rest', () => {
    const result = { changes: 2, new_commits: true, state: 'OPEN' }

    expect(parseNotice(JSON.stringify({ type: 'listening', review_id: 4, listening: true }))).toEqual({ type: 'listening', reviewId: 4, listening: true })
    expect(parseNotice(JSON.stringify({ type: 'missed', review_id: 4 }))).toEqual({ type: 'missed', reviewId: 4 })
    expect(parseNotice(JSON.stringify({ type: 'synced', review_id: 4, result }))).toEqual({ type: 'synced', reviewId: 4, result })
    expect(parseNotice(JSON.stringify({ type: 'synced', review_id: 4, result: { changes: 'many' } }))).toBeNull()
    expect(parseNotice(JSON.stringify({ type: 'other', review_id: 4 }))).toBeNull()
    expect(parseNotice('not json')).toBeNull()
  })
})

describe('the stream of notices', () => {
  beforeEach(() => {
    FakeEventSource.install()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('opens one stream for all the reviews and closes it', () => {
    const notices: PullNotice[] = []
    const stop = followPullEvents([3, 1], (notice) => { notices.push(notice) }, vi.fn())
    const [source] = FakeEventSource.opened

    source.send({ type: 'missed', review_id: 3 })
    stop()

    expect(source.url).toBe('/api/pulls/events?review=3&review=1')
    expect(notices).toEqual([{ type: 'missed', reviewId: 3 }])
    expect(source.readyState).toBe(FakeEventSource.CLOSED)
  })

  it('asks again later when the server has no place, and leaves a dropped connection to the browser', () => {
    const onLost = vi.fn()
    const stop = followPullEvents([3], vi.fn(), onLost)

    FakeEventSource.opened[0].fail(FakeEventSource.CONNECTING)
    vi.advanceTimersByTime(RECONNECT_MS)
    expect(FakeEventSource.opened).toHaveLength(1)

    FakeEventSource.opened[0].fail(FakeEventSource.CLOSED)
    vi.advanceTimersByTime(RECONNECT_MS)
    expect(FakeEventSource.opened).toHaveLength(2)
    expect(onLost).toHaveBeenCalledTimes(2)

    FakeEventSource.opened[1].fail(FakeEventSource.CLOSED)
    stop()
    vi.advanceTimersByTime(RECONNECT_MS)
    expect(FakeEventSource.opened).toHaveLength(2)
  })

  it('opens nothing without reviews', () => {
    followPullEvents([], vi.fn(), vi.fn())()

    expect(FakeEventSource.opened).toEqual([])
  })
})
