import { useEffect, useState } from 'react'

import { useUpdateStatus } from '../api/hooks'
import { dismissUpdate, useDismissedUpdate } from '../settings/updateNotice'
import { ExternalLink } from './ExternalLink'

const FEEDBACK_MS = 1500

export function UpdateNotice() {
  const { data } = useUpdateStatus()
  const dismissed = useDismissedUpdate()
  const latest = data?.update_available ? data.latest_version : null
  if (!data || !latest || dismissed === latest) {
    return null
  }
  return (
    <aside className="update-notice" aria-label="Update available">
      <p>
        <strong>{`bussola ${latest} is available`}</strong>
        {data.current_version && <span className="update-notice-current">{` (you have ${data.current_version})`}</span>}
        {data.release_url && (
          <>
            {' · '}
            <ExternalLink href={data.release_url}>Release notes</ExternalLink>
          </>
        )}
      </p>
      {data.update_command && <UpdateCommand command={data.update_command} />}
      <button type="button" className="link" onClick={() => { dismissUpdate(latest) }}>
        Dismiss
      </button>
    </aside>
  )
}

function UpdateCommand({ command }: { command: string }) {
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
    <p className="update-notice-command">
      {'Update with '}
      <code>{command}</code>
      <button type="button" className="link" aria-label={`Copy ${command}`} onClick={copy}>
        {copied ? 'Copied' : 'Copy'}
      </button>
      {', then restart bussola.'}
    </p>
  )
}
