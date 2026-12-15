import { useSyncExternalStore } from 'react'

export const TABBED_QUERY = '(display-mode: tabbed)'

function tabbedQuery(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(TABBED_QUERY) : null
}

export function isTabbedDisplay(): boolean {
  return tabbedQuery()?.matches ?? false
}

function subscribe(onChange: () => void) {
  const query = tabbedQuery()
  query?.addEventListener('change', onChange)
  return () => { query?.removeEventListener('change', onChange) }
}

export function useTabbedDisplay(): boolean {
  return useSyncExternalStore(subscribe, isTabbedDisplay, () => false)
}
