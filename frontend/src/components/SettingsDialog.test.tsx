import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import { autoSyncHeld } from '../review/autoSyncHold'
import { setAutoSync } from '../settings/autoSync'
import { setDiffWrap } from '../settings/diffWrap'
import { SettingsButton } from './SettingsDialog'

function openSettings() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SettingsButton />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  return screen.getByRole('dialog', { name: 'Settings' })
}

function categoryButtons() {
  return within(screen.getByRole('navigation', { name: 'Setting categories' })).queryAllByRole('button')
}

function search(value: string) {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search settings' }), { target: { value } })
}

function press(key: string) {
  fireEvent.keyDown(document.activeElement ?? document.body, { key })
}

function shownSettings() {
  return within(screen.getByRole('dialog')).queryAllByRole('region').filter((region) => region.classList.contains('setting')).map((region) => region.querySelector('h4')?.textContent)
}

describe('SettingsButton', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false
      this.dispatchEvent(new Event('close'))
    }
    Element.prototype.scrollIntoView = () => undefined
  })

  afterEach(() => {
    setAutoSync(true)
    window.localStorage.clear()
  })

  it('lists the categories on the left, focuses the search and shows the first category', () => {
    openSettings()

    expect(categoryButtons().map((button) => button.textContent)).toEqual(['Pull requests', 'Repositories', 'Appearance', 'Diff', 'AI'])
    expect(screen.getByRole('button', { name: 'Pull requests' })).toHaveAttribute('aria-current', 'true')
    expect(screen.getByRole('searchbox', { name: 'Search settings' })).toHaveFocus()
    expect(shownSettings()).toEqual(['Open pull request', 'Auto-sync'])
    expect(screen.getByLabelText('GitHub link')).toBeInTheDocument()

    expect(autoSyncHeld()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull()
    expect(autoSyncHeld()).toBe(false)
  })

  it('shows the settings of the selected category', () => {
    openSettings()

    fireEvent.click(screen.getByRole('button', { name: 'Diff' }))
    expect(screen.getByRole('button', { name: 'Diff' })).toHaveAttribute('aria-current', 'true')
    expect(shownSettings()).toEqual(['Diff layout', 'Line wrap', 'Unit width'])

    fireEvent.click(screen.getByRole('button', { name: 'AI' }))
    expect(shownSettings()).toEqual(['AI provider and features'])
  })

  it('moves between categories with the arrow keys, Home and End', () => {
    openSettings()
    const [first] = categoryButtons()
    first.focus()

    press('ArrowDown')
    expect(screen.getByRole('button', { name: 'Repositories' })).toHaveFocus()
    expect(shownSettings()).toEqual(['Add repository'])

    press('End')
    expect(screen.getByRole('button', { name: 'AI' })).toHaveFocus()
    expect(shownSettings()).toEqual(['AI provider and features'])

    press('ArrowDown')
    expect(screen.getByRole('button', { name: 'AI' })).toHaveFocus()

    press('ArrowUp')
    expect(screen.getByRole('button', { name: 'Diff' })).toHaveFocus()
    expect(shownSettings()).toEqual(['Diff layout', 'Line wrap', 'Unit width'])

    press('Home')
    expect(screen.getByRole('button', { name: 'Pull requests' })).toHaveFocus()
  })

  it('searches names and descriptions across categories and highlights the matches', () => {
    const dialog = openSettings()

    search('WRAP')
    expect(shownSettings()).toEqual(['Line wrap'])
    expect(categoryButtons().map((button) => button.textContent)).toEqual(['Diff'])
    expect(Array.from(dialog.querySelectorAll('.setting:not([hidden]) mark'), (mark) => mark.textContent)).toEqual(['wrap', 'Wrap'])

    search('model')
    expect(shownSettings()).toEqual(['AI provider and features'])

    search('effort')
    expect(shownSettings()).toEqual(['AI provider and features'])

    search('font')
    expect(shownSettings()).toEqual(['Code font'])
    expect(categoryButtons().map((button) => button.textContent)).toEqual(['Appearance'])

    search('diff wrap')
    expect(shownSettings()).toEqual(['Line wrap'])
    expect(Array.from(dialog.querySelectorAll('.setting:not([hidden]) mark'), (mark) => mark.textContent)).toEqual(['wrap', 'Wrap', 'diff'])
  })

  it('says so when no setting matches the search', () => {
    openSettings()

    search('nothing like this')
    expect(shownSettings()).toEqual([])
    expect(categoryButtons()).toEqual([])
    expect(screen.getByText('No settings match "nothing like this".')).toBeInTheDocument()

    search('')
    expect(shownSettings()).toEqual(['Open pull request', 'Auto-sync'])
  })

  it('keeps the stored value of a setting and saves changes to it', () => {
    setDiffWrap(false)
    openSettings()
    fireEvent.click(screen.getByRole('button', { name: 'Diff' }))

    const wrap = screen.getByRole('checkbox', { name: 'Wrap long lines' })
    expect(wrap).not.toBeChecked()
    fireEvent.click(wrap)
    expect(wrap).toBeChecked()
    expect(window.localStorage.getItem('bussola.diffWrap')).toBe('true')
  })

  it('turns auto-sync of pull requests off and on from the Pull requests category, on by default', () => {
    openSettings()

    const autoSync = screen.getByRole('checkbox', { name: 'Auto-sync open pull requests' })
    expect(autoSync).toBeChecked()

    fireEvent.click(autoSync)
    expect(autoSync).not.toBeChecked()
    expect(window.localStorage.getItem('bussola.autoSync')).toBe('false')

    search('marking files as viewed')
    expect(shownSettings()).toEqual(['Auto-sync'])
    expect(categoryButtons().map((button) => button.textContent)).toEqual(['Pull requests'])

    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-sync open pull requests' }))
    expect(window.localStorage.getItem('bussola.autoSync')).toBe('true')
  })
})
