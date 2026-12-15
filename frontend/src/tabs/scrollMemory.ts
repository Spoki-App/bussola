import { useEffect } from 'react'

import { unitElementId } from '../review/linkFocus'
import type { ScrollAnchor, TabStore } from './tabStore'

const UNIT_ID = /^unit-(\d+)$/
const ANCHOR_HEIGHTS = [1 / 3, 1 / 2, 1 / 6, 2 / 3]
const RESTORE_TIMEOUT_MS = 10_000
const SETTLE_MS = 1500
const USER_MOVES = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const

function unitIdOf(element: Element | null): number | null {
  for (let node = element; node; node = node.parentElement) {
    const match = UNIT_ID.exec(node.id)
    if (match) {
      return Number(match[1])
    }
  }
  return null
}

export function captureAnchor(): ScrollAnchor | null {
  const units = document.querySelector('main.units')
  if (window.scrollY === 0 || !units) {
    return null
  }
  const box = units.getBoundingClientRect()
  for (const height of ANCHOR_HEIGHTS) {
    const unitId = unitIdOf(document.elementFromPoint(box.left + box.width / 2, window.innerHeight * height))
    const element = unitId === null ? null : document.getElementById(unitElementId(unitId))
    if (unitId !== null && element) {
      return { unitId, offset: element.getBoundingClientRect().top }
    }
  }
  return null
}

export function restoreAnchor(anchor: ScrollAnchor): boolean {
  const element = document.getElementById(unitElementId(anchor.unitId))
  if (!element) {
    return false
  }
  const shift = element.getBoundingClientRect().top - anchor.offset
  if (Math.abs(shift) >= 1) {
    window.scrollTo({ top: window.scrollY + shift, behavior: 'instant' })
  }
  return true
}

export function useScrollMemory(reviewId: number, store: TabStore, restore: boolean) {
  useEffect(() => {
    const anchor = restore ? store.view(reviewId).anchor : null
    const deadline = Date.now() + RESTORE_TIMEOUT_MS
    let settledAt: number | null = null
    let restoring = anchor !== null
    let restoreFrame = 0
    let recordFrame = 0
    const stopRestoring = () => {
      restoring = false
      cancelAnimationFrame(restoreFrame)
    }
    const keepRestoring = () => {
      if (!restoring || !anchor) {
        return
      }
      if (restoreAnchor(anchor)) {
        settledAt ??= Date.now() + SETTLE_MS
      }
      if (Date.now() > (settledAt ?? deadline)) {
        stopRestoring()
        return
      }
      restoreFrame = requestAnimationFrame(keepRestoring)
    }
    const record = () => {
      if (restoring || recordFrame !== 0) {
        return
      }
      recordFrame = requestAnimationFrame(() => {
        recordFrame = 0
        store.remember(reviewId, { anchor: captureAnchor() })
      })
    }
    keepRestoring()
    window.addEventListener('scroll', record, { passive: true })
    for (const event of USER_MOVES) {
      window.addEventListener(event, stopRestoring, { passive: true })
    }
    return () => {
      stopRestoring()
      cancelAnimationFrame(recordFrame)
      window.removeEventListener('scroll', record)
      for (const event of USER_MOVES) {
        window.removeEventListener(event, stopRestoring)
      }
    }
  }, [reviewId, store, restore])
}
