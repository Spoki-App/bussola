import { setAutoSync, setReviewAutoSync, useAutoSync } from '../settings/autoSync'

const AUTO_SYNC_TITLE =
  'While a pull request review is open, sync its comments with GitHub and bring in new commits as a new revision by itself. It never sends your comments or marks files as viewed on GitHub: Sync does that. The Auto-sync switch of a pull request changes it for that one only.'

const ON_TITLE =
  'Auto-sync is on for this pull request: its comments are synced with GitHub and new commits are brought in by themselves, without sending your comments. Click to turn it off for this pull request only.'

const OFF_TITLE = 'Auto-sync is off for this pull request: bussola contacts GitHub for it only when you press Sync. Click to turn it on for this pull request only.'

export function AutoSyncCheckbox() {
  const enabled = useAutoSync()
  return (
    <label className="checkbox" title={AUTO_SYNC_TITLE}>
      <input type="checkbox" checked={enabled} onChange={(event) => { setAutoSync(event.target.checked) }} />
      Auto-sync open pull requests
    </label>
  )
}

export function AutoSyncSwitch({ reviewId }: { reviewId: number }) {
  const enabled = useAutoSync(reviewId)
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label="Auto-sync this pull request"
      className="auto-sync-switch"
      title={enabled ? ON_TITLE : OFF_TITLE}
      onClick={() => { setReviewAutoSync(reviewId, !enabled) }}
    >
      <span className="switch-track" aria-hidden="true" />
      {`Auto-sync ${enabled ? 'on' : 'off'}`}
    </button>
  )
}
