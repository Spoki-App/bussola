import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useExpandablePanel } from './useExpandablePanel'

const COLUMN_TOP = 100
const HEADER_HEIGHT = 50

function Harness() {
  const { expanded, expand, collapse, columnRef, frameRef, triggerRef, closeButtonRef, headerRef, contentRef } = useExpandablePanel()
  return (
    <aside ref={columnRef} data-testid="column" data-expanded={expanded}>
      <div ref={frameRef} data-testid="frame">
        <div ref={headerRef} data-testid="header">
          <button ref={triggerRef} type="button" onClick={expand}>Expand</button>
          <button ref={closeButtonRef} type="button" onClick={collapse}>Close</button>
        </div>
        <div ref={contentRef}>
          <p data-testid="first">first</p>
          <p data-testid="second">second</p>
        </div>
      </div>
    </aside>
  )
}

function scrollable(element: Element) {
  let value = 0
  Object.defineProperty(element, 'scrollTop', { configurable: true, get: () => value, set: (next: number) => { value = next } })
}

function layOut(column: HTMLElement, frame: HTMLElement) {
  const expanded = () => column.dataset.expanded === 'true'
  const place = (element: Element, top: () => number, height: number) => {
    vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() => DOMRect.fromRect({ x: 0, y: top(), width: 100, height }))
  }
  const contentTop = () => (expanded() ? HEADER_HEIGHT - frame.scrollTop : COLUMN_TOP + HEADER_HEIGHT - column.scrollTop)
  place(column, () => COLUMN_TOP, 400)
  place(frame, () => 0, 800)
  place(screen.getByTestId('first'), contentTop, 100)
  place(screen.getByTestId('second'), () => contentTop() + 100, 300)
}

function belowHeader(scroller: HTMLElement): number {
  return screen.getByTestId('second').getBoundingClientRect().top - scroller.getBoundingClientRect().top - HEADER_HEIGHT
}

describe('useExpandablePanel', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps the same content right under the sticky header when the panel moves between the column and the window', () => {
    render(<Harness />)
    const column = screen.getByTestId('column')
    const frame = screen.getByTestId('frame')
    Object.defineProperty(screen.getByTestId('header'), 'offsetHeight', { configurable: true, value: HEADER_HEIGHT })
    scrollable(column)
    scrollable(frame)
    layOut(column, frame)
    column.scrollTop = 140

    expect(belowHeader(column)).toBe(-40)

    fireEvent.click(screen.getByRole('button', { name: 'Expand' }))

    expect(belowHeader(frame)).toBe(-40)

    frame.scrollTop += 20
    column.scrollTop = 0
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(belowHeader(column)).toBe(-60)
    expect(column.scrollTop).toBe(160)
  })
})
