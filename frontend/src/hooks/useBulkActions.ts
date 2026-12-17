import { describeError } from '../api/client'
import { useBulkApprove, useBulkRevoke } from '../api/hooks'
import type { BulkApprovalResult, BulkRevocationResult, Unit } from '../api/types'
import { plural } from '../review/text'
import { canBulkApprove, canBulkRevoke } from '../review/unitSelection'

export interface BulkActions {
  approvable: number
  revocable: number
  busy: boolean
  error: string | null
  approve: () => void
  revoke: () => void
}

export function approvedMessage(result: BulkApprovalResult): string {
  const skipped = result.skipped_unit_ids.length
  return [`Approved ${plural(result.approved_unit_ids.length, 'unit')}.`, skipped > 0 ? `${plural(skipped, 'unit')} needed no approval.` : ''].join(' ').trim()
}

export function revokedMessage(result: BulkRevocationResult): string {
  const skipped = result.skipped_unit_ids.length
  return [`Revoked your approval of ${plural(result.revoked_unit_ids.length, 'unit')}.`, skipped > 0 ? `${plural(skipped, 'unit')} had no approval of yours to revoke.` : '']
    .join(' ')
    .trim()
}

export function useBulkActions(reviewId: number, selected: readonly Unit[], onDone: (message: string) => void): BulkActions {
  const bulkApprove = useBulkApprove(reviewId)
  const bulkRevoke = useBulkRevoke(reviewId)
  const approvable = selected.filter(canBulkApprove)
  const revocable = selected.filter(canBulkRevoke)
  const busy = bulkApprove.isPending || bulkRevoke.isPending
  const failure = bulkApprove.error ?? bulkRevoke.error
  const request = (units: Unit[]) => ({ revision_id: units[0].revision_id, unit_ids: units.map((unit) => unit.id) })

  return {
    approvable: approvable.length,
    revocable: revocable.length,
    busy,
    error: failure ? describeError(failure) : null,
    approve: () => {
      if (busy || approvable.length === 0) {
        return
      }
      bulkRevoke.reset()
      bulkApprove.mutate(request(approvable), { onSuccess: (result) => { onDone(approvedMessage(result)) } })
    },
    revoke: () => {
      if (busy || revocable.length === 0) {
        return
      }
      bulkApprove.reset()
      bulkRevoke.mutate(request(revocable), { onSuccess: (result) => { onDone(revokedMessage(result)) } })
    },
  }
}
