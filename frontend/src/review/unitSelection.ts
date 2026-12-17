import type { Unit } from '../api/types'
import { filesInOrder, type FileNode } from './fileTree'

export type CheckState = 'unchecked' | 'indeterminate' | 'checked'

export interface UnitSelection {
  ids: ReadonlySet<number>
  anchor: number | null
}

export const NO_UNITS_SELECTED: UnitSelection = { ids: new Set(), anchor: null }

export function checkState(unitIds: readonly number[], selected: ReadonlySet<number>): CheckState {
  const count = unitIds.filter((id) => selected.has(id)).length
  if (count === 0) {
    return 'unchecked'
  }
  return count === unitIds.length ? 'checked' : 'indeterminate'
}

export function withUnits(selection: UnitSelection, unitIds: readonly number[], checked: boolean): UnitSelection {
  const ids = new Set(selection.ids)
  for (const id of unitIds) {
    if (checked) {
      ids.add(id)
    } else {
      ids.delete(id)
    }
  }
  return { ...selection, ids }
}

export function clickUnit(selection: UnitSelection, order: readonly number[], unitId: number, checked: boolean, extend: boolean): UnitSelection {
  const range = extend ? unitRange(order, selection.anchor, unitId) : [unitId]
  return { ...withUnits(selection, range, checked), anchor: unitId }
}

export function unitRange(order: readonly number[], anchor: number | null, target: number): number[] {
  const from = anchor === null ? -1 : order.indexOf(anchor)
  const to = order.indexOf(target)
  if (from < 0 || to < 0) {
    return [target]
  }
  return order.slice(Math.min(from, to), Math.max(from, to) + 1)
}

export function selectedIn(units: readonly Unit[], selection: UnitSelection): Unit[] {
  return selection.ids.size === 0 ? [] : units.filter((unit) => selection.ids.has(unit.id))
}

export function canBulkApprove(unit: Unit): boolean {
  return unit.todo
}

export function canBulkRevoke(unit: Unit): boolean {
  return unit.action === 'revoke' || unit.action === 'revoke_lines' || unit.rows_approved > 0
}

export function unitIdsOf(units: readonly Unit[]): number[] {
  return units.map((unit) => unit.id)
}

export function nodeUnitIds(node: FileNode): number[] {
  return node.kind === 'file' ? unitIdsOf(node.group.units) : filesInOrder(node.children).flatMap((group) => unitIdsOf(group.units))
}
