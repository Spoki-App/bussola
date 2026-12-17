import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { approvedMessage, revokedMessage, type BulkActions } from '../hooks/useBulkActions'
import { BulkActionBar } from './BulkActionBar'

function actions(overrides: Partial<BulkActions> = {}): BulkActions {
  return { approvable: 2, revocable: 1, busy: false, error: null, approve: vi.fn(), revoke: vi.fn(), ...overrides }
}

describe('BulkActionBar', () => {
  it('shows nothing without a selection or a notice', () => {
    const { container } = render(<BulkActionBar count={0} actions={actions()} notice={null} onClear={() => undefined} onDismiss={() => undefined} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('runs the actions and clears the selection', () => {
    const bulk = actions()
    const onClear = vi.fn()
    render(<BulkActionBar count={3} actions={bulk} notice={null} onClear={onClear} onDismiss={() => undefined} />)

    expect(screen.getByRole('toolbar', { name: 'Selected units' })).toHaveTextContent('3 units selected')
    fireEvent.click(screen.getByRole('button', { name: 'Approve (2)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Revoke (1)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))

    expect(bulk.approve).toHaveBeenCalledOnce()
    expect(bulk.revoke).toHaveBeenCalledOnce()
    expect(onClear).toHaveBeenCalledOnce()
  })

  it('disables both actions while one runs and shows its error', () => {
    render(<BulkActionBar count={1} actions={actions({ busy: true, error: 'Revision not found' })} notice={null} onClear={() => undefined} onDismiss={() => undefined} />)

    expect(screen.getByRole('button', { name: 'Approve (2)' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Revoke (1)' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Clear selection' })).toBeEnabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Revision not found')
  })

  it('shows the outcome of the last action until dismissed', () => {
    const onDismiss = vi.fn()
    render(<BulkActionBar count={0} actions={actions()} notice="Approved 2 units." onClear={() => undefined} onDismiss={onDismiss} />)

    expect(screen.getByRole('status')).toHaveTextContent('Approved 2 units.')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})

describe('bulk action messages', () => {
  it('says how many units were approved and how many needed nothing', () => {
    expect(approvedMessage({ approved_unit_ids: [1], skipped_unit_ids: [] })).toBe('Approved 1 unit.')
    expect(approvedMessage({ approved_unit_ids: [1, 2], skipped_unit_ids: [3] })).toBe('Approved 2 units. 1 unit needed no approval.')
  })

  it('says how many approvals were revoked and how many units had none', () => {
    expect(revokedMessage({ revoked_unit_ids: [1, 2], skipped_unit_ids: [] })).toBe('Revoked your approval of 2 units.')
    expect(revokedMessage({ revoked_unit_ids: [], skipped_unit_ids: [4, 5] })).toBe('Revoked your approval of 0 units. 2 units had no approval of yours to revoke.')
  })
})
