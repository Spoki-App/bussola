export type StorageArea = 'local' | 'session'

function storageArea(area: StorageArea): Storage {
  return area === 'session' ? window.sessionStorage : window.localStorage
}

export function readStored(key: string, area: StorageArea = 'local'): string | null {
  try {
    return storageArea(area).getItem(key)
  } catch {
    return null
  }
}

export function readStoredJson(key: string, area: StorageArea = 'local'): unknown {
  try {
    return JSON.parse(readStored(key, area) ?? 'null')
  } catch {
    return null
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function writeStored(key: string, value: string, area: StorageArea = 'local'): void {
  try {
    storageArea(area).setItem(key, value)
  } catch {
    return
  }
}
