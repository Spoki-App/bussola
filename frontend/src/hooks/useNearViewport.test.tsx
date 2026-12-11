import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { bringNear, installIntersectionObserver, observedElements, observerMargins, reportAtMargin, sendFar } from '../test/intersectionObserver'
import { KEEP_MARGIN, SHOW_MARGIN, useNearViewport } from './useNearViewport'

function Probe({ name }: { name: string }) {
  const { ref, near, height } = useNearViewport()
  return <div ref={ref} data-testid={name} data-near={String(near)} data-height={String(height)} />
}

function probe(name = 'probe') {
  return screen.getByTestId(name)
}

describe('useNearViewport', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('counts everything as near when the browser cannot tell', () => {
    render(<Probe name="probe" />)

    expect(probe()).toHaveAttribute('data-near', 'true')
  })

  it('is near once close to the screen and remembers its height when far away', () => {
    installIntersectionObserver()
    render(<Probe name="probe" />)
    expect(probe()).toHaveAttribute('data-near', 'false')

    act(() => { bringNear(probe()) })
    expect(probe()).toHaveAttribute('data-near', 'true')

    act(() => { sendFar(probe(), 320) })
    expect(probe()).toHaveAttribute('data-near', 'false')
    expect(probe()).toHaveAttribute('data-height', '320')

    act(() => { bringNear(probe()) })
    expect(probe()).toHaveAttribute('data-near', 'true')
    expect(probe()).toHaveAttribute('data-height', 'null')
  })

  it('stays near until it leaves the wider margin, so a small scroll back and forth does not reload it', () => {
    installIntersectionObserver()
    render(<Probe name="probe" />)

    act(() => { reportAtMargin(KEEP_MARGIN, probe(), true) })
    expect(probe()).toHaveAttribute('data-near', 'false')

    act(() => { reportAtMargin(SHOW_MARGIN, probe(), true) })
    act(() => { reportAtMargin(SHOW_MARGIN, probe(), false) })
    expect(probe()).toHaveAttribute('data-near', 'true')

    act(() => { reportAtMargin(KEEP_MARGIN, probe(), false) })
    expect(probe()).toHaveAttribute('data-near', 'false')
  })

  it('shares one observer per margin and lets it go with the last element', () => {
    installIntersectionObserver()
    const { unmount } = render(
      <>
        <Probe name="first" />
        <Probe name="second" />
      </>,
    )

    expect(observerMargins().sort()).toEqual([SHOW_MARGIN, KEEP_MARGIN].sort())
    expect(observedElements()).toEqual([probe('first'), probe('second')])

    unmount()
    expect(observerMargins()).toEqual([])
  })
})
