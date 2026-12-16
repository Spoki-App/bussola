import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { keys } from '../api/hooks'
import { checkSession, resetSession, useSignedOut, type SessionCheck } from '../api/session'
import type { ReviewDetail } from '../api/types'
import { reviewIdFromPath, usePathname } from '../navigation'
import { bussolaLinkFor, pullRequestUrlFromPath, type PullRequestLink } from '../review/pullRequestLink'

export const SESSION_CHECK_MS = 2000
const DEFAULT_PORT = '8765'

type Address = Pick<Location, 'host' | 'port'>

export function SignedOutNotice({ address = window.location }: { address?: Address }) {
  const signedOut = useSignedOut()
  return signedOut ? <SignedOutSteps address={address} /> : null
}

function shownPullRequest(pathname: string, queryClient: QueryClient): PullRequestLink | null {
  const reviewId = reviewIdFromPath(pathname)
  const url = reviewId === null ? pullRequestUrlFromPath(pathname) : queryClient.getQueryData<ReviewDetail>(keys.review(reviewId))?.pull_request?.url
  return url ? bussolaLinkFor(url) : null
}

function useSessionCheck(queryClient: QueryClient): SessionCheck {
  const [state, setState] = useState<SessionCheck>('signed-out')
  useEffect(() => {
    let active = true
    const check = () => {
      void checkSession().then((result) => {
        if (!active) {
          return
        }
        if (result === 'signed-in') {
          resetSession()
          void queryClient.invalidateQueries()
        } else {
          setState(result)
        }
      })
    }
    check()
    const timer = window.setInterval(check, SESSION_CHECK_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [queryClient])
  return state
}

function SignedOutSteps({ address }: { address: Address }) {
  const queryClient = useQueryClient()
  const state = useSessionCheck(queryClient)
  const pullRequest = shownPullRequest(usePathname(), queryClient)
  const port = address.port || DEFAULT_PORT
  const serve = port === DEFAULT_PORT ? 'bussola serve' : `bussola serve --port ${port}`
  const running = state !== 'not-running'
  return (
    <section className="signed-out" role="alert" aria-labelledby="signed-out-title">
      <h2 id="signed-out-title">This window is signed out of bussola</h2>
      {running ? (
        <p>
          {'bussola is running, but this browser does not have its current session. This happens when bussola was started with a new session token, when the browser cookies were cleared, or when bussola is opened at another address ('}
          <code>127.0.0.1</code>
          {' and '}
          <code>localhost</code>
          {' sign in separately).'}
        </p>
      ) : (
        <p>{`bussola is not running at ${address.host}, so this window cannot sign in.`}</p>
      )}
      <ol>
        <li>
          <strong>Opened bussola from a pull request link?</strong>
          {' Open that link again, from where you found it: a '}
          <code>bussola://</code>
          {' link or a '}
          <code>https://bussola.spoki.com/</code>
          {' link. bussola opens it signed in, and starts first if it is not running. No terminal is needed.'}
          {pullRequest && (
            <>
              {' Or '}
              <a href={pullRequest.href}>{`open ${pullRequest.name} again`}</a>
              {' from here.'}
            </>
          )}
        </li>
        <li>
          <strong>{`Started it with ${serve}?`}</strong>
          {running ? ' Open the link it printed, in this browser. It starts with ' : ' Run it again and open the link it prints, in this browser. It starts with '}
          <code>{`http://127.0.0.1:${port}/?token=`}</code>
          .
        </li>
        <li>
          <strong>Neither, or no link at hand?</strong>
          {' Run '}
          <code>bussola open-link bussola://</code>
          {' in a terminal. It opens bussola with a new link, and starts it first if it is not running. With bussola links set up, you can also '}
          <a href="bussola://">open the bussola home page from a link</a>
          .
        </li>
      </ol>
      <p className="signed-out-note">This message goes away by itself once this browser is signed in, and the page loads again without losing what you typed.</p>
    </section>
  )
}
