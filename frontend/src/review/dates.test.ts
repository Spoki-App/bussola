import { describe, expect, it } from 'vitest'

import { formatDateTime, formatTime } from './dates'

describe('dates', () => {
  it('spells the month, so the day cannot be read as the month, and uses 24 hours', () => {
    expect(formatDateTime('2026-12-06T17:21:19')).toBe('6 Dec 2026, 17:21')
    expect(formatDateTime('2026-03-04T00:05:00')).toBe('4 Mar 2026, 00:05')
  })

  it('shows a time alone with 24 hours', () => {
    expect(formatTime(new Date('2026-12-06T09:03:00').getTime())).toBe('09:03')
  })
})
