import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { navigate } from './navigation'
import { setDisplayMode } from './test/matchMedia'
import { TABS_KEY } from './tabs/tabStore'

function renderApp() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App />
    </QueryClientProvider>,
  )
}

describe('App review tabs', () => {
  beforeEach(() => {
    localStorage.setItem(TABS_KEY, JSON.stringify({ tabs: [{ reviewId: 4, label: 'demo#4 Add totals' }, { reviewId: 9, label: 'demo#9 Fix rounding' }], closed: [] }))
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ detail: 'Not Found' }, { status: 404 }))))
    act(() => { navigate('/') })
  })

  afterEach(() => {
    localStorage.clear()
    vi.unstubAllGlobals()
    setDisplayMode('browser')
  })

  it('shows the tabs kept from before a reload in the top bar and moves between them with [ and ]', () => {
    renderApp()

    expect(screen.getByRole('link', { name: 'demo#4 Add totals' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'demo#9 Fix rounding' })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: '[' })
    expect(window.location.pathname).toBe('/reviews/9')

    fireEvent.keyDown(window, { key: ']' })
    expect(window.location.pathname).toBe('/reviews/4')
  })

  it('leaves the tabs to the window when the installed app shows its own tabs', () => {
    setDisplayMode('tabbed')
    renderApp()

    expect(screen.queryByRole('navigation', { name: 'Open reviews' })).toBeNull()

    fireEvent.keyDown(window, { key: ']' })
    expect(window.location.pathname).toBe('/')
  })
})
