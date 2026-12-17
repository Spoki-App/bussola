import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { SelectionCheckbox } from './SelectionCheckbox'

describe('SelectionCheckbox', () => {
  it('shows the three states, the partial one as indeterminate', () => {
    const { rerender } = render(<SelectionCheckbox state="unchecked" label="Select a.py" onToggle={() => undefined} />)
    const box = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select a.py' })
    expect([box.checked, box.indeterminate]).toEqual([false, false])

    rerender(<SelectionCheckbox state="indeterminate" label="Select a.py" onToggle={() => undefined} />)
    expect([box.checked, box.indeterminate]).toEqual([false, true])

    rerender(<SelectionCheckbox state="checked" label="Select a.py" onToggle={() => undefined} />)
    expect([box.checked, box.indeterminate]).toEqual([true, false])
  })

  it('asks to select everything from a partial state and to clear from a full one', () => {
    const onToggle = vi.fn()
    const { rerender } = render(<SelectionCheckbox state="indeterminate" label="Select" onToggle={onToggle} />)

    fireEvent.click(screen.getByRole('checkbox'))
    rerender(<SelectionCheckbox state="checked" label="Select" onToggle={onToggle} />)
    fireEvent.click(screen.getByRole('checkbox'))

    expect(onToggle.mock.calls).toEqual([
      [true, false],
      [false, false],
    ])
  })

  it('says when the click extends a range', () => {
    const onToggle = vi.fn()
    render(<SelectionCheckbox state="unchecked" label="Select" onToggle={onToggle} />)

    fireEvent.click(screen.getByRole('checkbox'), { shiftKey: true })

    expect(onToggle).toHaveBeenCalledWith(true, true)
  })

  it('does not start a text selection on shift-click', () => {
    render(<SelectionCheckbox state="unchecked" label="Select" onToggle={() => undefined} />)

    expect(fireEvent.mouseDown(screen.getByRole('checkbox'), { shiftKey: true })).toBe(false)
    expect(fireEvent.mouseDown(screen.getByRole('checkbox'))).toBe(true)
  })
})
