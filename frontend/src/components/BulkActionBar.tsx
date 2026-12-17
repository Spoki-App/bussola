import type { BulkActions } from '../hooks/useBulkActions'
import { plural } from '../review/text'
import { ErrorNote } from './Badges'

interface Props {
  count: number
  actions: BulkActions
  notice: string | null
  onClear: () => void
  onDismiss: () => void
}

export function BulkActionBar({ count, actions, notice, onClear, onDismiss }: Props) {
  if (count === 0) {
    return notice ? (
      <div className="bulk-bar" role="status">
        <span className="bulk-notice">{notice}</span>
        <button type="button" className="link" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    ) : null
  }
  return (
    <div className="bulk-bar" role="toolbar" aria-label="Selected units">
      <span className="bulk-count">{`${plural(count, 'unit')} selected`}</span>
      <button type="button" className="approve" disabled={actions.busy || actions.approvable === 0} title="Approve the selected units that still need review. Shortcut: a" onClick={actions.approve}>
        {`Approve (${String(actions.approvable)})`}
      </button>
      <button type="button" disabled={actions.busy || actions.revocable === 0} title="Revoke your approvals of the selected units, approved lines included" onClick={actions.revoke}>
        {`Revoke (${String(actions.revocable)})`}
      </button>
      <button type="button" className="link" title="Shortcut: Esc" onClick={onClear}>
        Clear selection
      </button>
      {actions.error && <ErrorNote message={actions.error} />}
    </div>
  )
}
