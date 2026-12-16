import { useEffect, useState } from 'react'

import { isRecord } from '../settings/storage'
import { parseGroup, type TabGroup, type TabPlace } from './tabGroups'
import { parseTab, parseTabs, type ReviewTab } from './tabList'

export const TAB_DRAG_TYPE = 'application/x-bussola-tab'
export const GROUP_DRAG_TYPE = 'application/x-bussola-tab-group'
export const TAB_CHANNEL = 'bussola.tabs'

export function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join('')
}

export const windowId = randomId()

export interface DraggedTab {
  tab: ReviewTab
  source: string
}

export interface DraggedGroup {
  group: TabGroup
  tabs: ReviewTab[]
  source: string
}

export type Dragged = DraggedTab | DraggedGroup

export interface MovedTabs {
  reviewIds: number[]
  source: string
}

let draggingFromHere = false

export function startTabDrag(data: DataTransfer, tab: ReviewTab): void {
  data.setData(TAB_DRAG_TYPE, JSON.stringify({ tab, source: windowId }))
  data.effectAllowed = 'copyMove'
  draggingFromHere = true
}

export function startGroupDrag(data: DataTransfer, group: TabGroup, tabs: readonly ReviewTab[]): void {
  data.setData(GROUP_DRAG_TYPE, JSON.stringify({ group, tabs, source: windowId }))
  data.effectAllowed = 'move'
  draggingFromHere = true
}

export function endTabDrag(): void {
  draggingFromHere = false
}

export function carriesTab(data: DataTransfer | null): data is DataTransfer {
  return data !== null && (carriesGroup(data) || Array.from(data.types).includes(TAB_DRAG_TYPE))
}

export function carriesGroup(data: DataTransfer): boolean {
  return Array.from(data.types).includes(GROUP_DRAG_TYPE)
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

export function readDraggedGroup(data: DataTransfer): DraggedGroup | null {
  try {
    const value: unknown = JSON.parse(data.getData(GROUP_DRAG_TYPE))
    if (!isRecord(value) || typeof value.source !== 'string') {
      return null
    }
    const group = parseGroup(value.group)
    const tabs = parseTabs(value.tabs)
    return group && tabs.length > 0 ? { group, tabs, source: value.source } : null
  } catch {
    return null
  }
}

export function readDragged(data: DataTransfer): Dragged | null {
  return carriesGroup(data) ? readDraggedGroup(data) : readDraggedTab(data)
}

export function parseMovedTabs(value: unknown): MovedTabs | null {
  if (!isRecord(value) || typeof value.source !== 'string' || !Array.isArray(value.reviewIds)) {
    return null
  }
  return { reviewIds: value.reviewIds.filter((reviewId) => typeof reviewId === 'number'), source: value.source }
}

export function announceMovedTabs(moved: MovedTabs): void {
  const channel = new BroadcastChannel(TAB_CHANNEL)
  channel.postMessage(moved)
  channel.close()
}

export function useTabDropInWindow(onDrop: ((dragged: Dragged, place: TabPlace) => void) | null, tabCount: number): boolean {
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
      const dragged = readDragged(event.dataTransfer)
      if (dragged) {
        onDrop(dragged, { index: tabCount, group: null })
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
