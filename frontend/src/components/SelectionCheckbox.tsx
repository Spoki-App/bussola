import { useEffect, useRef } from 'react'

import type { CheckState } from '../review/unitSelection'

interface Props {
  state: CheckState
  label: string
  onToggle: (checked: boolean, extend: boolean) => void
}

export function SelectionCheckbox({ state, label, onToggle }: Props) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = state === 'indeterminate'
    }
  }, [state])
  return (
    <input
      ref={ref}
      type="checkbox"
      className="select-box"
      aria-label={label}
      title={`${label}. Shift-click to select a range`}
      checked={state === 'checked'}
      onMouseDown={(event) => {
        if (event.shiftKey) {
          event.preventDefault()
        }
      }}
      onChange={(event) => {
        onToggle(event.target.checked, event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey)
      }}
    />
  )
}
