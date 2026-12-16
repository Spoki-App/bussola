import { beforeEach, describe, expect, it } from 'vitest'

import { EMPTY_TABS } from './tabList'
import { TABS_KEY, loadWindowTabs, saveWindowTabs, windowStart } from './windowTabs'

const ORIGIN = 'http://127.0.0.1:8765'
const SHARED = { tabs: [{ reviewId: 4, label: 'demo#4 Add totals' }], closed: [], groups: [] }
const OWN = { tabs: [{ reviewId: 9, label: 'demo#9 Fix rounding' }], closed: [{ reviewId: 4, label: 'demo#4 Add totals' }], groups: [] }

describe('window tabs', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('tells a reload, a window opened from another bussola page and a launch apart', () => {
    expect(windowStart('reload', `${ORIGIN}/reviews/4`, ORIGIN)).toBe('reloaded')
    expect(windowStart('back_forward', '', ORIGIN)).toBe('reloaded')
    expect(windowStart('navigate', `${ORIGIN}/reviews/4`, ORIGIN)).toBe('opened')
    expect(windowStart('navigate', 'https://github.com/demo/shop/pull/4', ORIGIN)).toBe('launched')
    expect(windowStart('navigate', '', ORIGIN)).toBe('launched')
    expect(windowStart(undefined, 'not a url', ORIGIN)).toBe('launched')
  })

  it('starts a window opened from another bussola window without its tabs', () => {
    localStorage.setItem(TABS_KEY, JSON.stringify(SHARED))
    sessionStorage.setItem(TABS_KEY, JSON.stringify(OWN))

    expect(loadWindowTabs('opened')).toEqual(EMPTY_TABS)
  })

  it('keeps the tabs of the window itself across a reload', () => {
    localStorage.setItem(TABS_KEY, JSON.stringify(SHARED))
    sessionStorage.setItem(TABS_KEY, JSON.stringify(OWN))

    expect(loadWindowTabs('reloaded')).toEqual(OWN)

    sessionStorage.clear()
    expect(loadWindowTabs('reloaded')).toEqual(SHARED)
  })

  it('brings back the tabs last saved when the app is opened again', () => {
    localStorage.setItem(TABS_KEY, JSON.stringify(SHARED))
    sessionStorage.setItem(TABS_KEY, JSON.stringify(OWN))

    expect(loadWindowTabs('launched')).toEqual(SHARED)
  })

  it('saves the tabs for the window and for the next launch', () => {
    saveWindowTabs(OWN)

    expect(JSON.parse(sessionStorage.getItem(TABS_KEY) ?? 'null')).toEqual(OWN)
    expect(JSON.parse(localStorage.getItem(TABS_KEY) ?? 'null')).toEqual(OWN)
  })
})
