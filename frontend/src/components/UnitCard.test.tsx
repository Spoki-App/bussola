import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DiffRow, Unit, UnitDiff, UnitState } from '../api/types'
import { LinkScrollContext, createLinkScroll } from '../review/linkFocus'
import { ReviewLinkContext, reviewLinkMaker } from '../review/reviewLink'
import { bringNear, installIntersectionObserver, sendFar } from '../test/intersectionObserver'
import { UnitCard } from './UnitCard'

function unit(state: UnitState, overrides: Partial<Unit> = {}): Unit {
  return {
    id: 1,
    revision_id: 1,
    path: 'app.py',
    old_path: null,
    module: null,
    kind: 'function',
    qualified_name: 'total',
    state,
    change_type: 'modified',
    base_changed: false,
    approval_id: state === 'approved' ? 'a1' : null,
    row_approvable: false,
    rows_total: 0,
    rows_approved: 0,
    binary: false,
    image: false,
    todo: !state.startsWith('approved'),
    action: state.startsWith('approved') ? 'revoke' : 'approve',
    open_threads: 0,
    head_start: null,
    head_end: null,
    ...overrides,
  }
}

function disclosure() {
  return screen.getByRole('button', { name: /Collapse unit|Expand unit/ })
}

describe('UnitCard', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('closes when approved and opens again when it needs review', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const client = new QueryClient()
    const card = (state: UnitState) => (
      <QueryClientProvider client={client}>
        <UnitCard reviewId={1} repoId={1} unit={unit(state)} focused={false} onFocus={() => undefined} register={() => undefined} />
      </QueryClientProvider>
    )
    const { rerender } = render(card('changed'))
    expect(disclosure()).toHaveAttribute('aria-expanded', 'true')

    rerender(card('approved'))
    expect(disclosure()).toHaveAttribute('aria-expanded', 'false')

    rerender(card('changed'))
    expect(disclosure()).toHaveAttribute('aria-expanded', 'true')
  })

  it('opens itself when a link points at it or at one of its threads', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    Element.prototype.scrollIntoView = () => undefined
    for (const elementId of ['unit-1', 'thread-t']) {
      const link = createLinkScroll()
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <LinkScrollContext value={link}>
            <UnitCard reviewId={1} repoId={1} unit={unit('approved')} focused={false} onFocus={() => undefined} register={() => undefined} />
          </LinkScrollContext>
        </QueryClientProvider>,
      )
      expect(disclosure()).toHaveAttribute('aria-expanded', 'false')

      act(() => { link.start({ unitId: 1, elementId }) })

      expect(disclosure()).toHaveAttribute('aria-expanded', 'true')
      view.unmount()
    }
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('ends a link to the unit even when its diff cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ detail: 'boom' }, { status: 500 }))))
    Element.prototype.scrollIntoView = () => undefined
    const link = createLinkScroll()
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <LinkScrollContext value={link}>
          <UnitCard reviewId={1} repoId={1} unit={unit('changed')} focused={false} onFocus={() => undefined} register={() => undefined} />
        </LinkScrollContext>
      </QueryClientProvider>,
    )

    act(() => { link.start({ unitId: 1, elementId: 'unit-1' }) })

    await waitFor(() => { expect(link.current()?.reached).toBe(true) })
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('offers a link to its first line only in a pull request review', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const client = new QueryClient()
    const card = (makeLink: ReturnType<typeof reviewLinkMaker>, overrides: Partial<Unit>) => (
      <QueryClientProvider client={client}>
        <ReviewLinkContext value={makeLink}>
          <UnitCard reviewId={1} repoId={1} unit={unit('approved', overrides)} focused={false} onFocus={() => undefined} register={() => undefined} />
        </ReviewLinkContext>
      </QueryClientProvider>
    )
    const makeLink = reviewLinkMaker('https://github.com/acme/widgets/pull/3')
    const { rerender } = render(card(makeLink, { head_start: 12, head_end: 20 }))
    expect(screen.getByRole('button', { name: 'Copy link to this unit' })).toBeInTheDocument()

    rerender(card(makeLink, { head_start: null, head_end: null }))
    expect(screen.queryByRole('button', { name: 'Copy link to this unit' })).toBeNull()

    rerender(card(null, { head_start: 12, head_end: 20 }))
    expect(screen.queryByRole('button', { name: 'Copy link to this unit' })).toBeNull()
  })

  it('shows the module before the name of every unit, methods included', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const client = new QueryClient()
    const card = (overrides: Partial<Unit>) => (
      <QueryClientProvider client={client}>
        <UnitCard reviewId={1} repoId={1} unit={unit('approved', overrides)} focused={false} onFocus={() => undefined} register={() => undefined} />
      </QueryClientProvider>
    )
    const { container, rerender } = render(card({ kind: 'method', module: 'shop.billing.invoices', qualified_name: 'InvoiceService.create' }))
    expect(container.querySelector('.unit-header .qualified-name')).toHaveAttribute('title', 'shop.billing.invoices.InvoiceService.create')
    expect(container.querySelector('.unit-header .qualified-name')?.textContent).toBe('shop.billing.invoices.InvoiceService.create')
    expect(screen.getByText('create')).toHaveClass('unit-name')

    rerender(card({ module: 'shop.app', kind: 'module', qualified_name: '' }))
    expect(container.querySelector('.unit-module')).toBeNull()
    expect(screen.getByText('Module code')).toBeInTheDocument()
  })

  it('opens a jump target and shows the base diff when the target is on the base side', () => {
    const fetchMock = vi.fn<(url: string) => Promise<never>>(() => new Promise(() => undefined))
    vi.stubGlobal('fetch', fetchMock)
    Element.prototype.scrollIntoView = vi.fn()
    const client = new QueryClient()
    const card = (target?: { unitId: number; line: number; side: 'head' | 'base' }) => (
      <QueryClientProvider client={client}>
        <UnitCard reviewId={1} repoId={1} unit={unit('approved')} focused={false} onFocus={() => undefined} register={() => undefined} navigationTarget={target} />
      </QueryClientProvider>
    )
    const { rerender } = render(card())
    expect(disclosure()).toHaveAttribute('aria-expanded', 'false')

    rerender(card({ unitId: 1, line: 3, side: 'head' }))
    expect(disclosure()).toHaveAttribute('aria-expanded', 'true')
    expect(fetchMock.mock.calls.map(([url]) => url).filter((url) => url.includes('/diff'))).toEqual(['/api/reviews/1/units/1/diff'])

    rerender(card({ unitId: 1, line: 3, side: 'base' }))
    expect(fetchMock.mock.calls.map(([url]) => url).at(-1)).toBe('/api/reviews/1/units/1/diff?mode=base')
  })
  it('drops the line selection when the diff shows other rows', async () => {
    const line = (change: DiffRow['change'], oldIndex: number | null, newIndex: number | null, text: string): DiffRow => ({
      change,
      old_index: oldIndex,
      new_index: newIndex,
      old_line: oldIndex === null ? null : oldIndex + 1,
      new_line: newIndex === null ? null : newIndex + 1,
      text,
      row_hash: change === 'context' ? null : text,
      approved: false,
      selection_id: null,
      placeholder: false,
    })
    const diffOf = (mode: UnitDiff['mode'], text: string): UnitDiff => ({
      unit_id: 1,
      mode,
      available_modes: ['base', 'approved'],
      approved_text_unavailable: false,
      binary: false,
      unified: 'diff --git a/app.py b/app.py\n--- a/app.py\n+++ b/app.py\n',
      rows: [line('context', 0, 0, 'TOTAL = 0'), line('added', null, 1, text)],
    })
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (!url.includes('/diff')) {
        return new Promise(() => undefined)
      }
      return Promise.resolve(Response.json(url.includes('mode=approved') ? diffOf('approved', 'LIMIT = 2') : diffOf('base', 'LIMIT = 1')))
    }))
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <UnitCard reviewId={1} repoId={1} unit={unit('changed', { kind: 'module', qualified_name: '', row_approvable: true, rows_total: 1 })} focused={false} onFocus={() => undefined} register={() => undefined} />
      </QueryClientProvider>,
    )
    const codeCell = async (text: string) => {
      let cell: Element | undefined
      await waitFor(() => {
        cell = [...container.querySelectorAll('td.diff-code')].find((candidate) => candidate.textContent === text)
        expect(cell).toBeDefined()
      })
      return cell as Element
    }

    fireEvent.click(await codeCell('LIMIT = 1'))
    expect(screen.getByRole('button', { name: 'Approve selection (1)' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Approved → current' }))
    await codeCell('LIMIT = 2')

    expect(screen.queryByRole('button', { name: /Approve selection/ })).toBeNull()
  })

  it('marks the line of the latest jump, whether a link or a code navigation', async () => {
    Element.prototype.scrollIntoView = () => undefined
    const row = (index: number): DiffRow => ({
      change: 'context',
      old_index: index,
      new_index: index,
      old_line: index + 1,
      new_line: index + 1,
      text: `step_${String(index + 1)}()`,
      row_hash: null,
      approved: false,
      selection_id: null,
      placeholder: false,
    })
    const diff: UnitDiff = {
      unit_id: 1,
      mode: 'base',
      available_modes: ['base'],
      approved_text_unavailable: false,
      binary: false,
      unified: 'diff --git a/app.py b/app.py\n--- a/app.py\n+++ b/app.py\n',
      rows: [row(0), row(1), row(2)],
    }
    vi.stubGlobal('fetch', vi.fn((url: string) => (url.includes('/diff') ? Promise.resolve(Response.json(diff)) : new Promise(() => undefined))))
    const card = (props: Partial<Parameters<typeof UnitCard>[0]>) => (
      <QueryClientProvider client={client}>
        <UnitCard reviewId={1} repoId={1} unit={unit('new')} focused={false} onFocus={() => undefined} register={() => undefined} {...props} />
      </QueryClientProvider>
    )
    const client = new QueryClient()
    const navigated = { unitId: 1, line: 1, side: 'head' as const }
    const view = render(card({ navigationTarget: navigated }))
    const marked = () => [...view.container.querySelectorAll('tr.row-target')].map((line) => line.textContent)
    await waitFor(() => { expect(marked()).toEqual([expect.stringContaining('step_1()')]) })

    view.rerender(card({ navigationTarget: navigated, linkedTarget: { unitId: 1, elementId: 'unit-1', line: 2, lastLine: 3 } }))
    expect(marked()).toEqual([expect.stringContaining('step_2()'), expect.stringContaining('step_3()')])

    view.rerender(card({ navigationTarget: { ...navigated, line: 3 }, linkedTarget: { unitId: 1, elementId: 'unit-1', line: 2, lastLine: 3 } }))
    expect(marked()).toEqual([expect.stringContaining('step_3()')])
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })

  it('offers the reviewed version when the unit changed since it was marked as reviewed', async () => {
    const diff: UnitDiff = {
      unit_id: 1,
      mode: 'reviewed',
      available_modes: ['base', 'reviewed'],
      approved_text_unavailable: false,
      binary: false,
      unified: '',
      rows: [],
    }
    vi.stubGlobal('fetch', vi.fn((url: string) => (url.includes('/diff') ? Promise.resolve(Response.json(diff)) : new Promise(() => undefined))))
    render(
      <QueryClientProvider client={new QueryClient()}>
        <UnitCard reviewId={1} repoId={1} unit={unit('new')} focused={false} onFocus={() => undefined} register={() => undefined} />
      </QueryClientProvider>,
    )

    expect(await screen.findByRole('button', { name: 'Reviewed → current' })).toHaveClass('active')
    expect(screen.getByRole('button', { name: 'Base → head' })).not.toHaveClass('active')
    expect(screen.queryByRole('button', { name: 'Approved → current' })).toBeNull()
  })

  it('shows each approve action as its own icon, named and titled by its label', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const client = new QueryClient()
    const card = (overrides: Partial<Unit>) => (
      <QueryClientProvider client={client}>
        <UnitCard reviewId={1} repoId={1} unit={unit('new', overrides)} focused={false} onFocus={() => undefined} register={() => undefined} />
      </QueryClientProvider>
    )
    const { rerender } = render(card({ action: 'approve' }))
    const icons = new Set<string | null | undefined>()
    for (const [action, label] of [['approve', 'Approve'], ['approve_under_name', 'Approve under this name'], ['confirm_removal', 'Confirm removal']] as const) {
      rerender(card({ action }))
      const button = screen.getByRole('button', { name: label })
      expect(button).toHaveAttribute('title', label)
      expect(button).toHaveTextContent('')
      icons.add(button.querySelector('svg path')?.getAttribute('d'))
    }
    expect(icons.size).toBe(3)
  })

  describe('on a long review', () => {
    const diff: UnitDiff = {
      unit_id: 1,
      mode: 'base',
      available_modes: ['base'],
      approved_text_unavailable: false,
      binary: false,
      unified: 'diff --git a/app.py b/app.py\n--- a/app.py\n+++ b/app.py\n',
      rows: [
        { change: 'context', old_index: 0, new_index: 0, old_line: 1, new_line: 1, text: 'TOTAL = 0', row_hash: null, approved: false, selection_id: null, placeholder: false },
        { change: 'added', old_index: null, new_index: 1, old_line: null, new_line: 2, text: 'LIMIT = 1', row_hash: 'LIMIT = 1', approved: false, selection_id: null, placeholder: false },
      ],
    }

    function stubDiffs() {
      const fetchMock = vi.fn((url: string) => (url.includes('/diff') ? Promise.resolve(Response.json(diff)) : new Promise<never>(() => undefined)))
      vi.stubGlobal('fetch', fetchMock)
      installIntersectionObserver()
      return () => fetchMock.mock.calls.filter(([url]) => url.includes('/diff')).length
    }

    function renderCard(focused = false) {
      return render(
        <QueryClientProvider client={new QueryClient()}>
          <UnitCard reviewId={1} repoId={1} unit={unit('new', { head_start: 10, head_end: 21 })} focused={focused} onFocus={() => undefined} register={() => undefined} />
        </QueryClientProvider>,
      )
    }

    function codeCell(container: HTMLElement): Element | undefined {
      return [...container.querySelectorAll('td.diff-code')].find((cell) => cell.textContent === 'LIMIT = 1')
    }

    async function diffShown(container: HTMLElement): Promise<Element> {
      await waitFor(() => { expect(codeCell(container)).toBeDefined() })
      return codeCell(container) as Element
    }

    function body(container: HTMLElement): HTMLElement {
      const element = container.querySelector<HTMLElement>('.unit-body')
      if (!element) {
        throw new Error('no unit body')
      }
      return element
    }

    it('loads and shows its diff only once it comes near the screen', async () => {
      const diffRequests = stubDiffs()
      const { container } = renderCard()

      expect(body(container)).toHaveClass('unit-body-placeholder')
      expect(body(container).style.getPropertyValue('--diff-placeholder-lines')).toBe('12')
      expect(diffRequests()).toBe(0)

      act(() => { bringNear(body(container)) })

      await diffShown(container)
      expect(diffRequests()).toBe(1)
    })

    it('puts its diff away when far off the screen, keeps its height and shows it again at once', async () => {
      stubDiffs()
      const { container } = renderCard()
      act(() => { bringNear(body(container)) })
      await diffShown(container)

      act(() => { sendFar(body(container), 240) })

      expect(codeCell(container)).toBeUndefined()
      expect(body(container)).toHaveClass('unit-body-placeholder')
      expect(body(container).style.height).toBe('240px')

      act(() => { bringNear(body(container)) })
      expect(codeCell(container)).toBeDefined()
    })

    it('keeps the diff of the focused unit even far off the screen', async () => {
      const diffRequests = stubDiffs()
      const { container } = renderCard(true)

      await diffShown(container)
      act(() => { sendFar(body(container), 240) })

      expect(codeCell(container)).toBeDefined()
      expect(diffRequests()).toBe(1)
    })

    it('keeps a diff where something is being written', async () => {
      stubDiffs()
      const { container } = renderCard()
      act(() => { bringNear(body(container)) })
      fireEvent.input(await diffShown(container))

      act(() => { sendFar(body(container), 240) })

      expect(codeCell(container)).toBeDefined()
    })
  })

  it('offers a checkbox to select the unit only when selection is on', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const client = new QueryClient()
    const onSelect = vi.fn()
    const onFocus = vi.fn()
    const card = (selected: boolean, select?: typeof onSelect) => (
      <QueryClientProvider client={client}>
        <UnitCard reviewId={1} repoId={1} unit={unit('new')} focused={false} selected={selected} onSelect={select} onFocus={onFocus} register={() => undefined} />
      </QueryClientProvider>
    )
    const { rerender, container } = render(card(false))

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()

    rerender(card(false, onSelect))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select total' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select total' }), { shiftKey: true })

    expect(onSelect.mock.calls).toEqual([
      [1, true, false],
      [1, true, true],
    ])
    expect(onFocus).toHaveBeenCalledWith(1)
    expect(container.querySelector('article')).not.toHaveClass('selected')

    rerender(card(true, onSelect))

    expect(screen.getByRole('checkbox', { name: 'Select total' })).toBeChecked()
    expect(container.querySelector('article')).toHaveClass('selected')
  })
})
