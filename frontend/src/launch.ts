import { signInWith } from './api/session'
import { navigate } from './navigation'
import { isTabbedDisplay } from './tabs/displayMode'

const TOKEN_PARAM = 'token'

interface LaunchParams {
  targetURL?: string | null
}

export interface LaunchQueue {
  setConsumer: (consumer: (params: LaunchParams) => void) => void
}

type Place = Pick<Location, 'origin' | 'pathname' | 'search' | 'hash'>

export function launchedPath(targetURL: string, current: Place): string | null {
  const target = new URL(targetURL, current.origin)
  if (target.origin !== current.origin) {
    return null
  }
  target.searchParams.delete(TOKEN_PARAM)
  const path = `${target.pathname}${target.search}${target.hash}`
  return path === `${current.pathname}${current.search}${current.hash}` ? null : path
}

export function launchToken(targetURL: string, origin: string): string | null {
  const target = new URL(targetURL, origin)
  return target.origin === origin ? target.searchParams.get(TOKEN_PARAM) : null
}

export function followLaunches(
  queue: LaunchQueue | undefined = (window as { launchQueue?: LaunchQueue }).launchQueue,
  signIn: (token: string) => Promise<void> = signInWith,
) {
  queue?.setConsumer(({ targetURL }) => {
    if (!targetURL) {
      return
    }
    const token = launchToken(targetURL, window.location.origin)
    if (token) {
      void signIn(token).then(() => { openLaunched(targetURL) })
    } else {
      openLaunched(targetURL)
    }
  })
}

function openLaunched(targetURL: string) {
  const path = launchedPath(targetURL, window.location)
  if (path === null) {
    return
  }
  if (isTabbedDisplay()) {
    window.open(path, '_blank', 'noopener')
  } else {
    navigate(path)
  }
}
