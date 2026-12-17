import { act, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { autoSyncHeld, holdAutoSync, useAutoSyncHeld, useAutoSyncHold } from './autoSyncHold'

function Held() {
  return <p>{useAutoSyncHeld() ? 'held' : 'free'}</p>
}

function Holder({ active }: { active: boolean }) {
  useAutoSyncHold(active)
  return null
}

describe('auto-sync holds', () => {
  it('holds while any hold is taken, and a release counts once', () => {
    expect(autoSyncHeld()).toBe(false)
    const first = holdAutoSync()
    const second = holdAutoSync()

    first()
    first()
    expect(autoSyncHeld()).toBe(true)

    second()
    expect(autoSyncHeld()).toBe(false)
  })

  it('follows the components that hold it', () => {
    const { rerender } = render(
      <>
        <Held />
        <Holder active={false} />
      </>,
    )
    expect(screen.getByText('free')).toBeInTheDocument()

    rerender(
      <>
        <Held />
        <Holder active />
      </>,
    )
    expect(screen.getByText('held')).toBeInTheDocument()

    rerender(
      <>
        <Held />
        <Holder active={false} />
      </>,
    )
    expect(screen.getByText('free')).toBeInTheDocument()

    rerender(
      <>
        <Held />
        <Holder active />
      </>,
    )
    act(() => undefined)
    rerender(<Held />)
    expect(screen.getByText('free')).toBeInTheDocument()
  })
})
