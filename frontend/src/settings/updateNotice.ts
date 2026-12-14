import { useSyncExternalStore } from 'react'

import { readStored, writeStored } from './storage'

const STORAGE_KEY = 'bussola.updateDismissed'

const listeners = new Set<() => void>()

function snapshot(): string | null {
  return readStored(STORAGE_KEY)
}

export function dismissUpdate(version: string): void {
  writeStored(STORAGE_KEY, version)
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useDismissedUpdate(): string | null {
  return useSyncExternalStore(subscribe, snapshot)
}
