import { useEffect, useRef } from 'react'

import { isTyping } from './useKeyboardShortcuts'

function inModal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[aria-modal="true"], dialog[open]') !== null
}

export function useEscapeKey(onEscape: (() => void) | null) {
  const latest = useRef(onEscape)
  useEffect(() => {
    latest.current = onEscape
  })
  const active = onEscape !== null
  useEffect(() => {
    if (!active) {
      return undefined
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isTyping(event.target) || inModal(event.target)) {
        return
      }
      const handler = latest.current
      if (handler) {
        event.preventDefault()
        handler()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [active])
}
