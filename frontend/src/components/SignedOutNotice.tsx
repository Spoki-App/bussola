import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { checkSession, resetSession, useSignedOut, type SessionCheck } from '../api/session'

export const SESSION_CHECK_MS = 2000
const DEFAULT_PORT = '8765'

type Address = Pick<Location, 'host' | 'port'>

export function SignedOutNotice({ address = window.location }: { address?: Address }) {
  const signedOut = useSignedOut()
  return signedOut ? <SignedOutSteps address={address} /> : null
}

function SignedOutSteps({ address }: { address: Address }) {
  const queryClient = useQueryClient()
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
  const port = address.port || DEFAULT_PORT
  const defaultPort = port === DEFAULT_PORT
  const serve = defaultPort ? 'bussola serve' : `bussola serve --port ${port}`
  return (
    <section className="signed-out" role="alert" aria-labelledby="signed-out-title">
      <h2 id="signed-out-title">This window is signed out of bussola</h2>
      {state === 'not-running' ? (
        <p>{`bussola is not running at ${address.host}, so this window cannot sign in.`}</p>
      ) : (
        <p>
          {'bussola is running, but this browser does not have its current session. This happens when bussola was started with a new session token, when the browser cookies were cleared, or when bussola is opened at another address ('}
          <code>127.0.0.1</code>
          {' and '}
          <code>localhost</code>
          {' sign in separately).'}
        </p>
      )}
      <ol>
        {state === 'not-running' ? (
          <li>
            {'Start it in a terminal with '}
            <code>{serve}</code>
            {' and open the link it prints, in this browser.'}
          </li>
        ) : (
          <li>
            {'Open the link printed by '}
            <code>{serve}</code>
            {' in this browser. It starts with '}
            <code>{`http://127.0.0.1:${port}/?token=`}</code>
            .
          </li>
        )}
        <li>
          {'No terminal output to copy the link from? Run '}
          <code>bussola open-link bussola://</code>
          {' in a terminal. It opens bussola with a new link, and starts it first if it is not running.'}
          {defaultPort && (
            <>
              {' With bussola links set up ('}
              <code>bussola install-handler</code>
              {'), you can '}
              <a href="bussola://">open bussola from a link</a>
              {' instead.'}
            </>
          )}
        </li>
      </ol>
      <p className="signed-out-note">This message goes away by itself once this browser is signed in, and the page loads again without losing what you typed.</p>
    </section>
  )
}
