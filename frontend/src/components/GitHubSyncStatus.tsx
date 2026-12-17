import { describeError } from '../api/client'
import { GITHUB_SYNC_INTERVAL_MS, useGitHubSync } from '../api/forge'
import type { AutoReceiveStatus } from '../hooks/useAutoReceive'
import { plural } from '../review/text'
import { setAutoSync } from '../settings/autoSync'

const SYNC_TITLE = `Auto-sync is on: comments, replies, edits and resolved threads are synced with GitHub every ${String(GITHUB_SYNC_INTERVAL_MS / 60000)} minutes while this page is open, and when you come back to it. New commits are brought in as a new revision without sending your comments or marking files as viewed. Turn it off in Settings, Pull requests.`

const OFF_TITLE = 'Auto-sync is off: bussola does not contact GitHub by itself for this review. Sync (r) brings in the new commits and comments and sends yours. Turn it on here or in Settings, Pull requests.'

const RECEIVE_TITLE = 'Fetch the new commits and the comments from GitHub without sending your comments, so you can check them against the new code first.'

interface Props {
  reviewId: number
  headSha: string | undefined
  unsentComments: number
  busy: boolean
  onReceive: () => void
  auto: AutoReceiveStatus
}

function ReceiveButton({ busy, onReceive, className }: { busy: boolean; onReceive: () => void; className?: string }) {
  return (
    <button type="button" className={className} title={RECEIVE_TITLE} disabled={busy} onClick={onReceive}>
      Get new commits without sending
    </button>
  )
}

function autoNote(auto: AutoReceiveStatus): string | null {
  if (auto.phase === 'deferred') {
    return 'Auto-sync brings them in once you finish the comment you are writing and close any open dialog.'
  }
  if (auto.phase === 'failed') {
    return `Auto-sync could not bring them in (${auto.error}) and tries again later.`
  }
  return null
}

function NewCommitsNotice({ unsentComments, busy, onReceive, auto }: Omit<Props, 'reviewId' | 'headSha'>) {
  if (auto.phase === 'receiving') {
    return <p className="notice">New commits were pushed to this pull request. Auto-sync is bringing them in without sending your comments...</p>
  }
  const note = autoNote(auto)
  if (unsentComments === 0) {
    return <p className="notice">{`New commits were pushed to this pull request. ${note ?? 'Use Sync to review them.'}`}</p>
  }
  return (
    <p className="notice">
      {`New commits were pushed to this pull request. ${note ? `${note} ` : ''}Sync brings them in and sends your ${plural(unsentComments, 'comment')}. `}
      <ReceiveButton busy={busy} onReceive={onReceive} />
    </p>
  )
}

export function GitHubSyncStatus({ reviewId, headSha, unsentComments, busy, onReceive, auto }: Props) {
  const sync = useGitHubSync(reviewId, headSha)
  const syncedAt = sync.dataUpdatedAt ? new Date(sync.dataUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : null
  const off = auto.phase === 'off'
  const newCommits = sync.data?.new_commits === true

  return (
    <>
      {off ? (
        <p className="muted sync-status" title={OFF_TITLE}>
          {'Auto-sync is off: new commits and comments come in only when you press Sync. '}
          <button type="button" className="link" onClick={() => { setAutoSync(true) }}>
            Turn on auto-sync
          </button>
          {!newCommits && unsentComments > 0 && (
            <>
              {' \u00b7 '}
              <ReceiveButton busy={busy} onReceive={onReceive} className="link" />
            </>
          )}
        </p>
      ) : (
        <p className="muted sync-status" title={SYNC_TITLE}>
          {sync.isFetching && 'Syncing comments with GitHub...'}
          {!sync.isFetching && sync.isError && `Could not sync comments with GitHub: ${describeError(sync.error)}`}
          {!sync.isFetching && !sync.isError && syncedAt && `Comments synced with GitHub at ${syncedAt}`}
        </p>
      )}
      {newCommits && <NewCommitsNotice unsentComments={unsentComments} busy={busy} onReceive={onReceive} auto={auto} />}
    </>
  )
}
