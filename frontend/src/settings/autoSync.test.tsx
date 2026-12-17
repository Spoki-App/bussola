import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { autoSyncEnabled, setAutoSync, setReviewAutoSync, syncAutoSync, useAutoSync } from './autoSync'

function Shown({ reviewId }: { reviewId?: number }) {
  return <p>{useAutoSync(reviewId) ? 'on' : 'off'}</p>
}

function storageChange(key: string | null, value: string | null) {
  if (key !== null) {
    if (value === null) {
      window.localStorage.removeItem(key)
    } else {
      window.localStorage.setItem(key, value)
    }
  }
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key, newValue: value })) })
}

describe('auto-sync setting', () => {
  afterEach(() => {
    window.localStorage.clear()
    setAutoSync(true)
  })

  it('is turned off for one review and leaves the others on', () => {
    render(<Shown reviewId={1} />)

    act(() => { setReviewAutoSync(1, false) })

    expect(screen.getByText('off')).toBeInTheDocument()
    expect([autoSyncEnabled(), autoSyncEnabled(1), autoSyncEnabled(2)]).toEqual([true, false, true])
  })

  it('keeps the choice of a review when the setting changes, and follows the setting again once they agree', () => {
    setAutoSync(false)
    setReviewAutoSync(1, true)
    expect([autoSyncEnabled(1), autoSyncEnabled(2)]).toEqual([true, false])

    setReviewAutoSync(1, false)
    setAutoSync(true)

    expect([autoSyncEnabled(1), autoSyncEnabled(2)]).toEqual([true, true])
  })

  it('follows the choice for a review made in another window, and ignores a stored value it cannot read', () => {
    syncAutoSync()
    render(<Shown reviewId={1} />)

    storageChange('bussola.autoSync.reviews', '{"1": false, "2": "no"}')
    expect(screen.getByText('off')).toBeInTheDocument()
    expect(autoSyncEnabled(2)).toBe(true)

    storageChange('bussola.autoSync.reviews', 'not json')
    expect(screen.getByText('on')).toBeInTheDocument()
  })

  it('is on when nothing is stored and remembers a change', () => {
    syncAutoSync()
    expect(autoSyncEnabled()).toBe(true)
    render(<Shown />)
    expect(screen.getByText('on')).toBeInTheDocument()

    act(() => { setAutoSync(false) })

    expect(screen.getByText('off')).toBeInTheDocument()
    expect(window.localStorage.getItem('bussola.autoSync')).toBe('false')
  })

  it('follows a change made in another window, and goes back on when the storage is cleared there', () => {
    syncAutoSync()
    render(<Shown />)

    storageChange('bussola.autoSync', 'false')
    expect(screen.getByText('off')).toBeInTheDocument()

    storageChange('bussola.diffWrap', 'false')
    expect(screen.getByText('off')).toBeInTheDocument()

    window.localStorage.clear()
    storageChange(null, null)
    expect(screen.getByText('on')).toBeInTheDocument()
  })

  it('treats any stored value other than false as on', () => {
    window.localStorage.setItem('bussola.autoSync', 'yes')
    syncAutoSync()
    expect(autoSyncEnabled()).toBe(true)
  })
})
