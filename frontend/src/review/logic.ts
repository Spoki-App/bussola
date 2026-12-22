import type { Review, Unit, UnitFilter, UnitState } from '../api/types'
import { readStored, writeStored } from '../settings/storage'

export const STATE_LABELS: Record<UnitState, string> = {
  approved: 'Approved',
  approved_moved: 'Approved (moved)',
  changed: 'Changed since approval',
  partial: 'Partly approved',
  removed: 'Removed',
  new: 'New',
}

export const STATE_ORDER: UnitState[] = ['new', 'changed', 'partial', 'removed', 'approved', 'approved_moved']

export const FILTER_LABELS: Record<UnitFilter, string> = {
  all: 'All',
  todo: 'To review',
  since_last: 'Since my last review',
  changed: 'Changed since approval',
}

const UNIT_FILTER_KEY = 'bussola.unitFilter'

function isUnitFilter(value: unknown): value is UnitFilter {
  return typeof value === 'string' && Object.hasOwn(FILTER_LABELS, value)
}

export function loadUnitFilter(): UnitFilter {
  const stored = readStored(UNIT_FILTER_KEY)
  return isUnitFilter(stored) ? stored : 'all'
}

export function saveUnitFilter(filter: UnitFilter): void {
  writeStored(UNIT_FILTER_KEY, filter)
}

export interface FileGroup {
  path: string
  oldPath: string | null
  units: Unit[]
  todo: number
  complete: boolean
}

export function groupByFile(units: Unit[]): FileGroup[] {
  const groups = new Map<string, FileGroup>()
  for (const unit of units) {
    const group = groups.get(unit.path) ?? { path: unit.path, oldPath: unit.old_path, units: [], todo: 0, complete: true }
    group.units.push(unit)
    if (unit.todo) {
      group.todo += 1
      group.complete = false
    }
    groups.set(unit.path, group)
  }
  return [...groups.values()]
}

export function progressPercent(review: Pick<Review, 'approved' | 'total'>): number {
  return review.total === 0 ? 100 : Math.round((review.approved / review.total) * 100)
}

export function nextTodoIndex(units: Unit[], fromIndex: number): number {
  for (let step = 1; step <= units.length; step += 1) {
    const index = (fromIndex + step + units.length) % units.length
    if (units[index].todo) {
      return index
    }
  }
  return -1
}

export function focusedPosition(units: Unit[], focusedId: number | null): number {
  if (focusedId === null) {
    return units.length > 0 ? 0 : -1
  }
  return units.findIndex((unit) => unit.id === focusedId)
}

export function clampIndex(index: number, length: number): number {
  return length === 0 ? -1 : Math.min(Math.max(index, 0), length - 1)
}

export function unitTitle(unit: Pick<Unit, 'qualified_name' | 'kind'>): string {
  if (unit.qualified_name) {
    return unit.qualified_name
  }
  return unit.kind === 'module' ? 'Module code' : 'Whole file'
}

export function shortSha(sha: string): string {
  return sha.slice(0, 8)
}

const UNKNOWN_DIFF_LINES = 8

export function estimatedDiffLines(unit: Pick<Unit, 'head_start' | 'head_end'>): number {
  return unit.head_start === null || unit.head_end === null ? UNKNOWN_DIFF_LINES : Math.max(unit.head_end - unit.head_start + 1, 1)
}
