import { describe, expect, it } from 'vitest'

import { GROUP_DRAG_TYPE, TAB_DRAG_TYPE, readDraggedGroup, readDraggedTab } from './tabDrag'

function carrying(value: string, carried = TAB_DRAG_TYPE): DataTransfer {
  return { getData: (type: string) => (type === carried ? value : '') } as unknown as DataTransfer
}

describe('dragged tabs', () => {
  it('reads a dragged tab and refuses anything else', () => {
    expect(readDraggedTab(carrying(JSON.stringify({ tab: { reviewId: 4, label: 'demo#4' }, source: 'w' })))).toEqual({ tab: { reviewId: 4, label: 'demo#4' }, source: 'w' })
    expect(readDraggedTab(carrying(JSON.stringify({ tab: { reviewId: -1 }, source: 'w' })))).toBeNull()
    expect(readDraggedTab(carrying(JSON.stringify({ tab: { reviewId: 4 } })))).toBeNull()
    expect(readDraggedTab(carrying('not json'))).toBeNull()
  })

  it('reads a dragged group with its tabs and refuses one without tabs', () => {
    const group = { id: 'g', name: 'Checkout', color: 'blue', collapsed: true }
    const tabs = [{ reviewId: 4, label: 'demo#4', group: 'g' }]

    expect(readDraggedGroup(carrying(JSON.stringify({ group, tabs, source: 'w' }), GROUP_DRAG_TYPE))).toEqual({ group, tabs, source: 'w' })
    expect(readDraggedGroup(carrying(JSON.stringify({ group, tabs: [], source: 'w' }), GROUP_DRAG_TYPE))).toBeNull()
    expect(readDraggedGroup(carrying(JSON.stringify({ group: {}, tabs, source: 'w' }), GROUP_DRAG_TYPE))).toBeNull()
  })
})
