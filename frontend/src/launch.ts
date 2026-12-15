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

export function followLaunches(queue: LaunchQueue | undefined = (window as { launchQueue?: LaunchQueue }).launchQueue) {
  queue?.setConsumer(({ targetURL }) => {
    const path = targetURL ? launchedPath(targetURL, window.location) : null
    if (path === null) {
      return
    }
    if (isTabbedDisplay()) {
      window.open(path, '_blank', 'noopener')
    } else {
      navigate(path)
    }
  })
}
