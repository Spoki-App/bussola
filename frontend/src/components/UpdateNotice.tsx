import { useEffect, useRef, useState, type ReactNode } from 'react'

import { describeError } from '../api/client'
import { useInstallUpdate, useReleaseNotes, useUpdateStatus } from '../api/hooks'
import type { UpdateStatus } from '../api/types'
import { hasUnsavedText, useBussolaRestart, type RestartPhase } from '../hooks/useBussolaRestart'
import { dismissUpdate, useDismissedUpdate } from '../settings/updateNotice'
import { ExternalLink } from './ExternalLink'
import { Markdown } from './Markdown'
import { Spinner } from './Spinner'

const FEEDBACK_MS = 1500
const DETAILS_ID = 'update-notice-more'

export function UpdateNotice() {
  const { data } = useUpdateStatus()
  const dismissed = useDismissedUpdate()
  const install = useInstallUpdate()
  const restart = useBussolaRestart(data?.job.installed_version ?? null)
  const [expanded, setExpanded] = useState(false)

  if (restart.phase) {
    return <Notice>{restartBody(restart.phase, restart)}</Notice>
  }
  if (!data) {
    return null
  }
  const { job } = data
  if (job.state === 'running') {
    return (
      <Notice>
        <p role="status">
          <Spinner />
          {` Updating bussola${data.latest_version ? ` to ${data.latest_version}` : ''}...`}
        </p>
        <UpdateOutput output={job.output} collapsed />
      </Notice>
    )
  }
  if (job.state === 'succeeded') {
    return (
      <Notice>
        <p role="status">
          <strong>{`bussola ${job.installed_version ?? ''} is installed.`}</strong>
          {' Restart bussola to run it.'}
        </p>
        <button type="button" className="primary" onClick={restart.ask} disabled={!data.can_restart}>
          Restart now
        </button>
        {!data.can_restart && (
          <p className="update-notice-note">
            {'This bussola was not started with '}
            <code>bussola serve</code>
            {', so restart it by hand.'}
          </p>
        )}
        {job.output && <UpdateOutput output={job.output} collapsed />}
      </Notice>
    )
  }
  const latest = data.update_available ? data.latest_version : null
  if (!latest || dismissed === latest) {
    return null
  }
  const dismiss = (
    <button type="button" className="link update-notice-dismiss" onClick={() => { dismissUpdate(latest) }}>
      Dismiss
    </button>
  )
  if (job.state === 'failed') {
    return (
      <Notice>
        <p role="alert">
          <strong>The update failed.</strong>
          {job.error && ` ${job.error}.`}
        </p>
        {data.can_install && (
          <button type="button" onClick={() => { install.mutate() }} disabled={install.isPending}>
            Try again
          </button>
        )}
        {dismiss}
        <UpdateOutput output={job.output} />
        {data.update_command && <UpdateCommand label="Or update by hand with:" command={data.update_command} />}
      </Notice>
    )
  }
  const updateNow = data.can_install && (
    <button type="button" className="primary" onClick={() => { install.mutate() }} disabled={install.isPending}>
      Update now
    </button>
  )
  const command = data.update_command && (
    <UpdateCommand
      label={data.can_install ? 'Or update from a terminal:' : 'Update from a terminal:'}
      command={data.update_command}
      restartHint={!data.can_install}
    />
  )
  return (
    <Notice>
      <Headline status={data} latest={latest} expanded={expanded} onToggle={() => { setExpanded(!expanded) }} />
      {!expanded && updateNow}
      {dismiss}
      {!data.can_install && !expanded && command}
      {!data.can_install && data.install_note && <p className="update-notice-note">{`bussola cannot update itself here: ${data.install_note}.`}</p>}
      {expanded && (
        <div id={DETAILS_ID} className="update-notice-more">
          <ReleaseNotesList latest={latest} releaseUrl={data.release_url} />
          {updateNow}
          {command}
        </div>
      )}
      {install.error && <p role="alert" className="update-notice-note">{describeError(install.error)}</p>}
    </Notice>
  )
}

function ReleaseNotesList({ latest, releaseUrl }: { latest: string; releaseUrl: string | null }) {
  const { data, error, isPending } = useReleaseNotes(latest, true)
  const link = releaseUrl && <ExternalLink href={releaseUrl}>Release notes on GitHub</ExternalLink>
  if (isPending) {
    return (
      <p role="status">
        <Spinner />
        {' Loading the release notes...'}
      </p>
    )
  }
  if (error || data.length === 0) {
    return (
      <p className="update-notice-note">
        {error ? 'The release notes could not be loaded. ' : ''}
        {link}
      </p>
    )
  }
  return (
    <section className="update-notice-releases" aria-label="Release notes">
      {data.map((release) => (
        <article key={release.version}>
          <h3>
            <ExternalLink href={release.url}>{`bussola ${release.version}`}</ExternalLink>
          </h3>
          {release.notes ? <Markdown text={release.notes} media={false} /> : <p className="update-notice-note">No notes for this release.</p>}
        </article>
      ))}
    </section>
  )
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <aside className="update-notice" aria-label="bussola update">
      {children}
    </aside>
  )
}

function Headline({ status, latest, expanded, onToggle }: { status: UpdateStatus; latest: string; expanded: boolean; onToggle: () => void }) {
  return (
    <p>
      <strong>{`bussola ${latest} is available`}</strong>
      {status.current_version && <span className="update-notice-current">{` (you have ${status.current_version})`}</span>}
      {' · '}
      <button type="button" className="link" aria-expanded={expanded} aria-controls={DETAILS_ID} onClick={onToggle}>
        {expanded ? 'Show less' : 'Read more'}
      </button>
    </p>
  )
}

function restartBody(phase: RestartPhase, restart: ReturnType<typeof useBussolaRestart>): ReactNode {
  switch (phase.name) {
    case 'confirm':
      return (
        <>
          <p>
            <strong>Restart bussola now?</strong>
            {' It stops for a few seconds. Reviews, approvals and saved comments are kept, and what you are writing stays on this page.'}
          </p>
          <button type="button" className="primary" onClick={restart.restart} disabled={restart.pending}>
            Restart
          </button>
          <button type="button" onClick={restart.close} disabled={restart.pending}>
            Not now
          </button>
          {phase.error && <p role="alert" className="update-notice-note">{phase.error}</p>}
        </>
      )
    case 'busy':
      return (
        <>
          <p role="alert">
            <strong>{`${phase.message}.`}</strong>
            {' Wait for it to finish, or restart anyway.'}
          </p>
          <button type="button" onClick={restart.restartAnyway} disabled={restart.pending}>
            Restart anyway
          </button>
          <button type="button" onClick={restart.close} disabled={restart.pending}>
            Not now
          </button>
        </>
      )
    case 'restarting':
      return (
        <p role="status">
          <Spinner />
          {phase.slow ? ' bussola has not come back yet. If it stopped, start it again with ' : ' Restarting bussola...'}
          {phase.slow && <code>bussola serve</code>}
        </p>
      )
    case 'back':
      return <BackNotice version={phase.version} onClose={restart.close} />
  }
}

function BackNotice({ version, onClose }: { version: string; onClose: () => void }) {
  const unsaved = hasUnsavedText()
  return (
    <>
      <p role="status">
        <strong>{`bussola ${version} is running.`}</strong>
        {' Reload the page to load its new interface.'}
        {unsaved && ' Save what you are writing first: reloading clears it.'}
      </p>
      <button type="button" onClick={() => { window.location.reload() }}>
        Reload page
      </button>
      <button type="button" className="link update-notice-dismiss" onClick={onClose}>
        Dismiss
      </button>
    </>
  )
}

function UpdateOutput({ output, collapsed = false }: { output: string; collapsed?: boolean }) {
  const ref = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (ref.current) {
      ref.current.scrollTop = ref.current.scrollHeight
    }
  }, [output])
  if (!output) {
    return null
  }
  const pre = (
    <pre ref={ref} className="update-notice-output" aria-label="Update output">
      {output}
    </pre>
  )
  return collapsed ? (
    <details className="update-notice-details">
      <summary>Output</summary>
      {pre}
    </details>
  ) : (
    pre
  )
}

function UpdateCommand({ label, command, restartHint = false }: { label: string; command: string; restartHint?: boolean }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) {
      return undefined
    }
    const timer = window.setTimeout(() => { setCopied(false) }, FEEDBACK_MS)
    return () => { window.clearTimeout(timer) }
  }, [copied])
  const copy = () => {
    navigator.clipboard.writeText(command).then(
      () => { setCopied(true) },
      () => undefined,
    )
  }
  return (
    <div className="update-notice-command">
      <p>{label}</p>
      <div className="update-notice-command-box">
        <code>{command}</code>
        <button type="button" className="link" aria-label={`Copy ${command}`} onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {restartHint && <p>Then restart bussola.</p>}
    </div>
  )
}
