import { setAutoSync, useAutoSync } from '../settings/autoSync'

const AUTO_SYNC_TITLE =
  'While a pull request review is open, sync its comments with GitHub and bring in new commits as a new revision by itself. It never sends your comments or marks files as viewed on GitHub: Sync does that.'

export function AutoSyncCheckbox() {
  const enabled = useAutoSync()
  return (
    <label className="checkbox" title={AUTO_SYNC_TITLE}>
      <input type="checkbox" checked={enabled} onChange={(event) => { setAutoSync(event.target.checked) }} />
      Auto-sync open pull requests
    </label>
  )
}
