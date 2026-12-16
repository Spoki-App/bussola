import { describe, expect, it } from 'vitest'

import { TAB_DRAG_TYPE, dropIndex, readDraggedTab } from './tabDrag'

function carrying(value: string): DataTransfer {
  return { getData: (type: string) => (type === TAB_DRAG_TYPE ? value : '') } as unknown as DataTransfer
}

describe('dragged tabs', () => {
  it('drops before the first tab whose middle is past the pointer, or at the end', () => {
    expect(dropIndex([50, 150, 250], 10)).toBe(0)
    expect(dropIndex([50, 150, 250], 160)).toBe(2)
    expect(dropIndex([50, 150, 250], 300)).toBe(3)
    expect(dropIndex([], 0)).toBe(0)
  })

  it('reads a dragged tab and refuses anything else', () => {
    expect(readDraggedTab(carrying(JSON.stringify({ tab: { reviewId: 4, label: 'demo#4' }, source: 'w' })))).toEqual({ tab: { reviewId: 4, label: 'demo#4' }, source: 'w' })
    expect(readDraggedTab(carrying(JSON.stringify({ tab: { reviewId: -1 }, source: 'w' })))).toBeNull()
    expect(readDraggedTab(carrying(JSON.stringify({ tab: { reviewId: 4 } })))).toBeNull()
    expect(readDraggedTab(carrying('not json'))).toBeNull()
  })
})
