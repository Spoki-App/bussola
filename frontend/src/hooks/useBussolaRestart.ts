import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { ApiError, describeError, getJson } from '../api/client'
import { useRestartBussola } from '../api/hooks'
import type { UpdateStatus } from '../api/types'

export const RESTART_POLL_MS = 1000
export const RESTART_SLOW_MS = 60_000
const BUSY_CODE = 'restart_busy'

export type RestartPhase =
  | { name: 'confirm'; error: string | null }
  | { name: 'busy'; message: string }
  | { name: 'restarting'; version: string; slow: boolean }
  | { name: 'back'; version: string }

export function useBussolaRestart(version: string | null) {
  const client = useQueryClient()
  const restart = useRestartBussola()
  const [phase, setPhase] = useState<RestartPhase | null>(null)
  const waitingFor = phase?.name === 'restarting' ? phase.version : null

  useEffect(() => {
    if (waitingFor === null) {
      return undefined
    }
    let done = false
    const started = Date.now()
    const timer = window.setInterval(() => {
      if (Date.now() - started >= RESTART_SLOW_MS) {
        setPhase((current) => (current?.name === 'restarting' && !current.slow ? { ...current, slow: true } : current))
      }
      getJson<UpdateStatus>('/updates').then(
        (status) => {
          if (done || status.current_version !== waitingFor) {
            return
          }
          done = true
          window.clearInterval(timer)
          setPhase({ name: 'back', version: waitingFor })
          void client.invalidateQueries()
        },
        () => undefined,
      )
    }, RESTART_POLL_MS)
    return () => {
      done = true
      window.clearInterval(timer)
    }
  }, [waitingFor, client])

  const start = (force: boolean) => {
    if (version === null) {
      return
    }
    restart.mutate(force, {
      onSuccess: () => { setPhase({ name: 'restarting', version, slow: false }) },
      onError: (error) => {
        if (!(error instanceof ApiError)) {
          setPhase({ name: 'restarting', version, slow: false })
        } else if (error.code === BUSY_CODE) {
          setPhase({ name: 'busy', message: error.message })
        } else {
          setPhase({ name: 'confirm', error: describeError(error) })
        }
      },
    })
  }

  return {
    phase,
    pending: restart.isPending,
    ask: () => { setPhase({ name: 'confirm', error: null }) },
    close: () => { setPhase(null) },
    restart: () => { start(false) },
    restartAnyway: () => { start(true) },
  }
}

export function hasUnsavedText(root: ParentNode = document): boolean {
  const fields = Array.from(root.querySelectorAll('textarea')).some((field) => field.value.trim() !== '')
  const editors = Array.from(root.querySelectorAll<HTMLElement>('[contenteditable="true"]')).some((field) => field.textContent.trim() !== '')
  return fields || editors
}
