import { useCallback, useEffect, useRef } from 'react'

import { holdAutoSync } from '../review/autoSyncHold'

export function useModalDialog() {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = ref.current
    if (element && !element.open) {
      element.showModal()
      element.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    }
    const release = holdAutoSync()
    return () => {
      release()
      element?.close()
    }
  }, [])

  const close = useCallback(() => {
    ref.current?.close()
  }, [])

  return { ref, close }
}
