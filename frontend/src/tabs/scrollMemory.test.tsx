import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { captureAnchor, restoreAnchor, useScrollMemory } from './scrollMemory'
import { createTabStore } from './tabStore'

function placeUnit(unitId: number, top: () => number): HTMLElement {
  const units = document.querySelector('main.units') ?? document.body.appendChild(Object.assign(document.createElement('main'), { className: 'units' }))
  const card = document.createElement('article')
  card.id = `unit-${String(unitId)}`
  card.innerHTML = '<table><tbody><tr><td class="diff-code">code</td></tr></tbody></table>'
  card.getBoundingClientRect = () => ({ top: top(), bottom: top() + 300, left: 0, right: 800, width: 800, height: 300, x: 0, y: top(), toJSON: () => ({}) })
  units.append(card)
  return card
}

describe('scroll memory', () => {
  let scrollY = 0
  const scrollTo = vi.fn((options: ScrollToOptions) => { scrollY = options.top ?? scrollY })

  beforeEach(() => {
    scrollY = 0
    scrollTo.mockClear()
    vi.stubGlobal('scrollTo', scrollTo)
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY })
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    Reflect.deleteProperty(document, 'elementFromPoint')
  })

  it('remembers the unit in the upper part of the screen and how far it is from the top', () => {
    const card = placeUnit(5, () => 120 - scrollY)
    scrollY = 40
    document.elementFromPoint = () => card.querySelector('td')

    expect(captureAnchor()).toEqual({ unitId: 5, offset: 80 })
  })

  it('remembers nothing at the top of the page', () => {
    const card = placeUnit(5, () => 120)
    document.elementFromPoint = () => card

    expect(captureAnchor()).toBeNull()
  })

  it('scrolls the remembered unit back to the same place', () => {
    placeUnit(5, () => 900 - scrollY)

    expect(restoreAnchor({ unitId: 5, offset: 100 })).toBe(true)
    expect(scrollY).toBe(800)
    expect(restoreAnchor({ unitId: 6, offset: 100 })).toBe(false)
  })

  it('waits for the unit to be listed, then stops at the first move of the user', async () => {
    const store = createTabStore(() => ({ tabs: [{ reviewId: 3, label: '' }], closed: [], groups: [] }), () => undefined)
    store.remember(3, { anchor: { unitId: 5, offset: 100 } })
    renderHook(() => { useScrollMemory(3, store, true) })

    await new Promise((done) => requestAnimationFrame(done))
    expect(scrollTo).not.toHaveBeenCalled()

    let top = 2000
    placeUnit(5, () => top - scrollY)
    await waitFor(() => { expect(scrollY).toBe(1900) })

    act(() => { window.dispatchEvent(new Event('wheel')) })
    top = 2500
    await new Promise((done) => requestAnimationFrame(done))

    expect(scrollY).toBe(1900)
  })

  it('records where the user scrolls to', async () => {
    const store = createTabStore(() => ({ tabs: [{ reviewId: 3, label: '' }], closed: [], groups: [] }), () => undefined)
    const card = placeUnit(7, () => 600 - scrollY)
    document.elementFromPoint = () => card
    renderHook(() => { useScrollMemory(3, store, true) })

    scrollY = 300
    act(() => { window.dispatchEvent(new Event('scroll')) })

    await waitFor(() => { expect(store.view(3).anchor).toEqual({ unitId: 7, offset: 300 }) })
  })
})
