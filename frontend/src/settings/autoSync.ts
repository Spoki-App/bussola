import { useSyncExternalStore } from 'react'

import { readStored, writeStored } from './storage'

export const AUTO_SYNC_KEY = 'bussola.autoSync'

const listeners = new Set<() => void>()
let current: boolean | undefined

function loadAutoSync(): boolean {
  return readStored(AUTO_SYNC_KEY) !== 'false'
}

export function autoSyncEnabled(): boolean {
  current ??= loadAutoSync()
  return current
}

function update(enabled: boolean): void {
  if (current === enabled) {
    return
  }
  current = enabled
  for (const listener of listeners) {
    listener()
  }
}

export function setAutoSync(enabled: boolean): void {
  writeStored(AUTO_SYNC_KEY, String(enabled))
  update(enabled)
}

export function syncAutoSync(): void {
  update(loadAutoSync())
  window.addEventListener('storage', (event) => {
    if (event.key === AUTO_SYNC_KEY || event.key === null) {
      update(loadAutoSync())
    }
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useAutoSync(): boolean {
  return useSyncExternalStore(subscribe, autoSyncEnabled)
}
