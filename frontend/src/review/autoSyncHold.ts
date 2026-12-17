import { useEffect, useSyncExternalStore } from 'react'

const holds = new Set<symbol>()
const listeners = new Set<() => void>()

function changed(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function holdAutoSync(): () => void {
  const hold = Symbol('auto-sync hold')
  holds.add(hold)
  changed()
  return () => {
    if (holds.delete(hold)) {
      changed()
    }
  }
}

export function autoSyncHeld(): boolean {
  return holds.size > 0
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useAutoSyncHeld(): boolean {
  return useSyncExternalStore(subscribe, autoSyncHeld)
}

export function useAutoSyncHold(active: boolean): void {
  useEffect(() => (active ? holdAutoSync() : undefined), [active])
}
