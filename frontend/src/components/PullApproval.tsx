import type { PullApproval } from '../api/types'
import { PULL_APPROVAL_LABELS } from '../review/pullApproval'

const ICON_PATHS: Record<PullApproval, string> = { approved: 'M3 8.5l3.2 3.2L13 4.8', changes_requested: 'M8 3v6M5 6h6M5 12.5h6' }

const NOTES: Record<PullApproval, string> = {
  approved: 'Pull request approved on GitHub',
  changes_requested: 'Changes requested on GitHub',
}

function ApprovalIcon({ approval }: { approval: PullApproval }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d={ICON_PATHS[approval]} />
    </svg>
  )
}

export function PullApprovalBadge({ approval }: { approval: PullApproval }) {
  return (
    <span className={`badge pull-approval ${approval}`} title={`${NOTES[approval]}, as of the last sync`}>
      <ApprovalIcon approval={approval} />
      {PULL_APPROVAL_LABELS[approval]}
    </span>
  )
}

export function PullApprovalMark({ approval }: { approval: PullApproval }) {
  return (
    <span className={`review-tab-mark pull-approval ${approval}`} role="img" aria-label={NOTES[approval]} title={NOTES[approval]}>
      <ApprovalIcon approval={approval} />
    </span>
  )
}
