import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { Unit } from '../api/types'
import { buildFileTree } from '../review/fileTree'
import { groupByFile } from '../review/logic'
import { FileTree } from './FileTree'

function unit(id: number, path: string): Unit {
  return {
    id,
    revision_id: 1,
    path,
    old_path: null,
    module: null,
    kind: 'function',
    qualified_name: `f${String(id)}`,
    state: 'new',
    change_type: 'modified',
    base_changed: false,
    approval_id: null,
    row_approvable: false,
    rows_total: 0,
    rows_approved: 0,
    binary: false,
    image: false,
    todo: true,
    action: 'approve',
    open_threads: 0,
    head_start: null,
    head_end: null,
  }
}

const tree = buildFileTree(groupByFile([unit(1, 'src/a.py'), unit(2, 'src/a.py'), unit(3, 'src/b.py'), unit(4, 'README.md')]))

function box(name: string): HTMLInputElement {
  return screen.getByRole('checkbox', { name })
}

describe('FileTree selection', () => {
  it('shows no checkboxes without a selection', () => {
    render(<FileTree nodes={tree} onSelect={() => undefined} />)

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('marks folders and files as checked, partly checked or unchecked from the selected units', () => {
    render(<FileTree nodes={tree} onSelect={() => undefined} selection={{ selected: new Set([1, 3]), onToggle: () => undefined }} />)

    expect(box('Select folder src').indeterminate).toBe(true)
    expect(box('Select file src/a.py').indeterminate).toBe(true)
    expect(box('Select file src/b.py')).toBeChecked()
    expect(box('Select file README.md')).not.toBeChecked()
    expect(box('Select file README.md').indeterminate).toBe(false)
  })

  it('toggles every unit below a folder, or of a file, and still opens files and folders', () => {
    const onToggle = vi.fn()
    const onSelect = vi.fn()
    render(<FileTree nodes={tree} onSelect={onSelect} selection={{ selected: new Set([1, 2, 3]), onToggle }} />)

    fireEvent.click(box('Select folder src'))
    fireEvent.click(box('Select file README.md'))
    fireEvent.click(screen.getByRole('button', { name: /README\.md/ }))
    fireEvent.click(screen.getByRole('button', { name: /^src/ }))

    expect(onToggle.mock.calls).toEqual([
      [[1, 2, 3], false],
      [[4], true],
    ])
    expect(onSelect).toHaveBeenCalledWith('README.md')
    expect(screen.queryByRole('checkbox', { name: 'Select file src/a.py' })).not.toBeInTheDocument()
  })
})
