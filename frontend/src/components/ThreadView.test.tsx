import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Thread } from '../api/types'
import { LinkScrollContext, createLinkScroll } from '../review/linkFocus'
import { ThreadView } from './ThreadView'

function thread(canDelete: boolean, resolvable: boolean): Thread {
  return {
    id: 't1',
    scope: 'review',
    path: null,
    module: null,
    kind: null,
    qualified_name: null,
    side: null,
    status: 'open',
    resolvable,
    created_by: { id: 1, email: 'a@b.c', name: 'Alice', ai: false },
    created_at: '2026-10-28T10:00:00Z',
    line_text: null,
    line_count: 1,
    context_before: [],
    context_after: [],
    outdated: false,
    anchor: null,
    comments: [],
    can_delete: canDelete,
  }
}

function renderThread(canDelete: boolean, resolvable = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ThreadView reviewId={1} thread={thread(canDelete, resolvable)} />
    </QueryClientProvider>,
  )
}

describe('ThreadView deletion', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('asks for confirmation before deleting', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ id: 't1', deleted: true })))
    vi.stubGlobal('fetch', fetchMock)
    renderThread(true)

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(fetchMock).not.toHaveBeenCalledWith('/api/threads/t1', expect.objectContaining({ method: 'DELETE' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete thread' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('/api/threads/t1', expect.objectContaining({ method: 'DELETE' }))
    })
  })

  it('hides the delete button when the thread cannot be deleted', () => {
    renderThread(false)

    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })
})

describe('ThreadView resolution', () => {
  it('offers Resolve on a thread that can be resolved', () => {
    renderThread(false, true)

    expect(screen.getByRole('button', { name: 'Resolve' })).toBeTruthy()
  })

  it('hides Resolve on a comment on the whole review', () => {
    renderThread(false, false)

    expect(screen.queryByRole('button', { name: 'Resolve' })).toBeNull()
  })
})

describe('ThreadView links', () => {
  it('opens a resolved thread that a link points at', () => {
    Element.prototype.scrollIntoView = () => undefined
    const link = createLinkScroll()
    const resolved = { ...thread(false, true), status: 'resolved' as const }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <LinkScrollContext value={link}>
          <ThreadView reviewId={1} thread={resolved} />
        </LinkScrollContext>
      </QueryClientProvider>,
    )
    expect(screen.getByRole('button', { name: '▸' })).toHaveAttribute('aria-expanded', 'false')

    act(() => { link.start({ unitId: null, elementId: 'thread-t1' }) })

    expect(screen.getByRole('button', { name: '▾' })).toHaveAttribute('aria-expanded', 'true')
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })
})

describe('ThreadView line links', () => {
  it('opens a resolved thread when a link highlights its lines', () => {
    Element.prototype.scrollIntoView = () => undefined
    const link = createLinkScroll()
    const resolved: Thread = {
      ...thread(false, true),
      scope: 'unit',
      status: 'resolved',
      line_text: 'return 0',
      anchor: { revision_id: 1, line_offset: 0, outdated: false, unit_id: 7, file_line: 12, end_file_line: 12 },
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <LinkScrollContext value={link}>
          <ThreadView reviewId={1} thread={resolved} />
        </LinkScrollContext>
      </QueryClientProvider>,
    )

    act(() => { link.start({ unitId: 7, elementId: 'unit-7', line: 13 }) })
    expect(screen.getByRole('button', { name: '▸' })).toHaveAttribute('aria-expanded', 'false')

    act(() => { link.start({ unitId: 7, elementId: 'unit-7', line: 12, lastLine: 12 }) })
    expect(screen.getByRole('button', { name: '▾' })).toHaveAttribute('aria-expanded', 'true')
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })
})

describe('ThreadView authors', () => {
  it('marks threads and comments the AI review added', () => {
    const ai = { id: 2, email: 'anthropic.claude-opus-5-5@ai.bussola.invalid', name: 'Anthropic API (claude-opus-5-5)', ai: true }
    const comment = { id: 'c1', thread_id: 't1', author: ai, body: 'Missing check.', created_at: '2026-10-28T10:00:00Z', edited_at: null, deleted: false, mine: false, remote_url: null }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ThreadView reviewId={1} thread={{ ...thread(true, true), created_by: ai, comments: [comment] }} />
      </QueryClientProvider>,
    )

    expect(screen.getAllByText('Anthropic API (claude-opus-5-5)')).toHaveLength(2)
    expect(screen.getAllByTitle('Added by the AI review')).toHaveLength(2)
  })
})

describe('ThreadView reply', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows a collapsed reply field with the avatar that expands on focus', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ id: 1, email: 'a@b.c', name: 'alice', ai: false }))))
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <ThreadView reviewId={1} thread={thread(false, true)} />
      </QueryClientProvider>,
    )

    await waitFor(() => {
      expect(container.querySelector('.reply-collapsed .avatar')).toHaveTextContent('A')
    })
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull()

    fireEvent.focus(screen.getByRole('textbox', { name: 'Reply' }))

    expect(screen.getByRole('button', { name: 'Reply' })).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox', { name: 'Reply (Markdown)' }), { target: { value: 'Half written' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('textbox', { name: 'Reply' })).toHaveAttribute('placeholder', 'Reply...')

    fireEvent.focus(screen.getByRole('textbox', { name: 'Reply' }))
    expect(screen.getByRole('textbox', { name: 'Reply (Markdown)' })).toHaveValue('Half written')
  })
})
