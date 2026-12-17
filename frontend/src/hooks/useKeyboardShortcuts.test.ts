import { fireEvent, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useKeyboardShortcuts } from './useKeyboardShortcuts'

function focusedInput(type: string): HTMLInputElement {
  const input = document.createElement('input')
  input.type = type
  document.body.append(input)
  input.focus()
  return input
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('useKeyboardShortcuts', () => {
  it('runs a shortcut while a checkbox has the focus', () => {
    const approve = vi.fn()
    renderHook(() => { useKeyboardShortcuts({ a: approve }) })

    fireEvent.keyDown(focusedInput('checkbox'), { key: 'a' })

    expect(approve).toHaveBeenCalledOnce()
  })

  it('leaves the keys typed in a text field alone', () => {
    const approve = vi.fn()
    renderHook(() => { useKeyboardShortcuts({ a: approve }) })

    fireEvent.keyDown(focusedInput('text'), { key: 'a' })

    expect(approve).not.toHaveBeenCalled()
  })
})
