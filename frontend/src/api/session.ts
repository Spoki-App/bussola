import { useSyncExternalStore } from 'react'

export const INVALID_TOKEN_CODE = 'invalid_token'
const HEALTH_URL = '/api/health'
const TOKEN_PARAM = 'token'

export type SessionCheck = 'signed-in' | 'signed-out' | 'not-running'

let signedOut = false
const listeners = new Set<() => void>()

function notify() {
  listeners.forEach((listener) => { listener() })
}

export function markSignedOut() {
  if (!signedOut) {
    signedOut = true
    notify()
  }
}

export function resetSession() {
  signedOut = false
  notify()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useSignedOut(): boolean {
  return useSyncExternalStore(subscribe, () => signedOut)
}

export async function checkSession(): Promise<SessionCheck> {
  try {
    const response = await fetch(HEALTH_URL, { credentials: 'same-origin', cache: 'no-store' })
    if (response.ok) {
      return 'signed-in'
    }
    const body = (await response.json().catch(() => ({}))) as { code?: unknown }
    return body.code === INVALID_TOKEN_CODE ? 'signed-out' : 'not-running'
  } catch {
    return 'not-running'
  }
}

export async function signInWith(token: string): Promise<void> {
  const url = `${HEALTH_URL}?${new URLSearchParams({ [TOKEN_PARAM]: token }).toString()}`
  await fetch(url, { credentials: 'same-origin', cache: 'no-store' }).catch(() => undefined)
}
