import { useEffect, useState } from 'react'

import { isRecord } from '../settings/storage'
import { parseTab, type ReviewTab } from './tabList'

export const TAB_DRAG_TYPE = 'application/x-bussola-tab'
export const TAB_CHANNEL = 'bussola.tabs'

export const windowId = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join('')

export interface DraggedTab {
  tab: ReviewTab
  source: string
}

export interface MovedTab {
  reviewId: number
  source: string
}

let draggingFromHere = false

export function startTabDrag(data: DataTransfer, tab: ReviewTab): void {
  data.setData(TAB_DRAG_TYPE, JSON.stringify({ tab, source: windowId }))
  data.effectAllowed = 'copyMove'
  draggingFromHere = true
}

export function endTabDrag(): void {
  draggingFromHere = false
}

export function carriesTab(data: DataTransfer | null): data is DataTransfer {
  return data !== null && Array.from(data.types).includes(TAB_DRAG_TYPE)
}

export function readDraggedTab(data: DataTransfer): DraggedTab | null {
  try {
    const value: unknown = JSON.parse(data.getData(TAB_DRAG_TYPE))
    const tab = isRecord(value) ? parseTab(value.tab) : null
    return tab && isRecord(value) && typeof value.source === 'string' ? { tab, source: value.source } : null
  } catch {
    return null
  }
}

export function parseMovedTab(value: unknown): MovedTab | null {
  if (!isRecord(value) || typeof value.source !== 'string' || typeof value.reviewId !== 'number') {
    return null
  }
  return { reviewId: value.reviewId, source: value.source }
}

export function announceMovedTab(moved: MovedTab): void {
  const channel = new BroadcastChannel(TAB_CHANNEL)
  channel.postMessage(moved)
  channel.close()
}

export function dropIndex(middles: readonly number[], x: number): number {
  const index = middles.findIndex((middle) => x < middle)
  return index < 0 ? middles.length : index
}

export function useTabDropInWindow(onDrop: ((dragged: DraggedTab, index: number) => void) | null, tabCount: number): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!onDrop) {
      return
    }
    const dragOver = (event: DragEvent) => {
      if (draggingFromHere || !carriesTab(event.dataTransfer)) {
        return
      }
      setOver(true)
      if (!event.defaultPrevented) {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
      }
    }
    const dragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) {
        setOver(false)
      }
    }
    const drop = (event: DragEvent) => {
      setOver(false)
      if (event.defaultPrevented || draggingFromHere || !carriesTab(event.dataTransfer)) {
        return
      }
      event.preventDefault()
      const dragged = readDraggedTab(event.dataTransfer)
      if (dragged) {
        onDrop(dragged, tabCount)
      }
    }
    document.addEventListener('dragover', dragOver)
    document.addEventListener('dragleave', dragLeave)
    document.addEventListener('drop', drop)
    return () => {
      document.removeEventListener('dragover', dragOver)
      document.removeEventListener('dragleave', dragLeave)
      document.removeEventListener('drop', drop)
    }
  }, [onDrop, tabCount])
  return over
}
