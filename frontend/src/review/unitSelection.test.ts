import { describe, expect, it } from 'vitest'

import type { ApprovalAction, Unit, UnitState } from '../api/types'
import { buildFileTree } from './fileTree'
import { groupByFile } from './logic'
import {
  NO_UNITS_SELECTED,
  canBulkApprove,
  canBulkRevoke,
  checkState,
  clickUnit,
  nodeUnitIds,
  selectedIn,
  unitRange,
  withUnits,
  type UnitSelection,
} from './unitSelection'

function unit(id: number, path: string, state: UnitState = 'new', overrides: Partial<Unit> = {}): Unit {
  const done = state === 'approved' || state === 'approved_moved'
  const action: ApprovalAction = state === 'approved' ? 'revoke' : state === 'approved_moved' ? 'approve_under_name' : state === 'removed' ? 'confirm_removal' : 'approve'
  return {
    id,
    revision_id: 1,
    path,
    old_path: null,
    module: null,
    kind: 'function',
    qualified_name: `f${String(id)}`,
    state,
    change_type: 'modified',
    base_changed: false,
    approval_id: state === 'approved' ? `approval-${String(id)}` : null,
    row_approvable: false,
    rows_total: 0,
    rows_approved: 0,
    binary: false,
    image: false,
    todo: !done,
    action,
    open_threads: 0,
    head_start: null,
    head_end: null,
    ...overrides,
  }
}

function selection(...ids: number[]): UnitSelection {
  return { ids: new Set(ids), anchor: ids.at(-1) ?? null }
}

describe('checkState', () => {
  it('is unchecked, indeterminate or checked by how many of the units are selected', () => {
    const selected = new Set([1, 2])

    expect(checkState([3, 4], selected)).toBe('unchecked')
    expect(checkState([2, 3], selected)).toBe('indeterminate')
    expect(checkState([1, 2], selected)).toBe('checked')
  })

  it('treats an empty group as unchecked', () => {
    expect(checkState([], new Set([1]))).toBe('unchecked')
  })
})

describe('withUnits', () => {
  it('adds or removes every unit given and keeps the others', () => {
    const added = withUnits(selection(1), [2, 3], true)
    const removed = withUnits(added, [1, 3], false)

    expect([...added.ids]).toEqual([1, 2, 3])
    expect([...removed.ids]).toEqual([2])
  })

  it('does not change the selection it was given', () => {
    const before = selection(1)

    withUnits(before, [2], true)

    expect([...before.ids]).toEqual([1])
  })
})

describe('clickUnit', () => {
  const order = [10, 20, 30, 40, 50]

  it('toggles one unit and makes it the anchor', () => {
    const next = clickUnit(NO_UNITS_SELECTED, order, 20, true, false)

    expect([...next.ids]).toEqual([20])
    expect(next.anchor).toBe(20)
    expect([...clickUnit(next, order, 20, false, false).ids]).toEqual([])
  })

  it('selects the units between the anchor and a shift-clicked unit, in both directions', () => {
    const forward = clickUnit(selection(20), order, 40, true, true)
    const backward = clickUnit(selection(40), order, 10, true, true)

    expect([...forward.ids].sort()).toEqual([20, 30, 40])
    expect([...backward.ids].sort()).toEqual([10, 20, 30, 40])
  })

  it('clears a range when the shift-clicked unit is being unchecked', () => {
    const next = clickUnit(selection(10, 20, 30, 40), order, 20, false, true)

    expect([...next.ids].sort()).toEqual([10])
  })

  it('toggles only the clicked unit when the anchor is no longer listed', () => {
    const next = clickUnit({ ids: new Set([99]), anchor: 99 }, order, 30, true, true)

    expect([...next.ids].sort()).toEqual([30, 99])
  })
})

describe('unitRange', () => {
  it('falls back to the target without an anchor', () => {
    expect(unitRange([1, 2, 3], null, 2)).toEqual([2])
  })
})

describe('selectedIn', () => {
  it('keeps only selected units that are listed, in list order', () => {
    const units = [unit(1, 'a.py'), unit(2, 'a.py'), unit(3, 'b.py')]

    expect(selectedIn(units, selection(3, 1, 42)).map((selected) => selected.id)).toEqual([1, 3])
    expect(selectedIn(units, NO_UNITS_SELECTED)).toEqual([])
  })
})

describe('bulk eligibility', () => {
  it('approves units still to review, confirmations of removal included', () => {
    expect(canBulkApprove(unit(1, 'a.py', 'new'))).toBe(true)
    expect(canBulkApprove(unit(1, 'a.py', 'changed'))).toBe(true)
    expect(canBulkApprove(unit(1, 'a.py', 'partial'))).toBe(true)
    expect(canBulkApprove(unit(1, 'a.py', 'removed'))).toBe(true)
    expect(canBulkApprove(unit(1, 'a.py', 'approved'))).toBe(false)
    expect(canBulkApprove(unit(1, 'a.py', 'approved_moved'))).toBe(false)
  })

  it('revokes approved units and units with approved lines, but not stale or moved approvals', () => {
    expect(canBulkRevoke(unit(1, 'a.py', 'approved'))).toBe(true)
    expect(canBulkRevoke(unit(1, 'a.py', 'approved', { action: 'revoke_lines', rows_approved: 3 }))).toBe(true)
    expect(canBulkRevoke(unit(1, 'a.py', 'partial', { rows_approved: 1 }))).toBe(true)
    expect(canBulkRevoke(unit(1, 'a.py', 'changed', { approval_id: 'old' }))).toBe(false)
    expect(canBulkRevoke(unit(1, 'a.py', 'approved_moved', { approval_id: 'elsewhere' }))).toBe(false)
    expect(canBulkRevoke(unit(1, 'a.py', 'new'))).toBe(false)
  })
})

describe('nodeUnitIds', () => {
  it('collects the units of a file or of every file under a folder', () => {
    const tree = buildFileTree(groupByFile([unit(1, 'src/a.py'), unit(2, 'src/deep/b.py'), unit(3, 'src/a.py'), unit(4, 'top.py')]))
    const [folder, file] = tree

    expect(nodeUnitIds(folder).sort()).toEqual([1, 2, 3])
    expect(nodeUnitIds(file)).toEqual([4])
  })
})
