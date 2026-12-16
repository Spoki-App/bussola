import { useMe } from './api/hooks'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { OpenPullRequestRoute } from './OpenPullRequestRoute'
import { ReviewRoute } from './ReviewRoute'
import { SettingsButton } from './components/SettingsDialog'
import { SignedOutNotice } from './components/SignedOutNotice'
import { UpdateNotice } from './components/UpdateNotice'
import { HomePage } from './pages/HomePage'
import { Link } from './Link'
import { reviewIdFromPath, usePathname } from './navigation'
import { pullRequestUrlFromPath } from './review/pullRequestLink'
import { useTabbedDisplay } from './tabs/displayMode'
import { ReviewTabs } from './tabs/ReviewTabs'
import { useTabDropInWindow } from './tabs/tabDrag'
import { useReviewTabs } from './tabs/useReviewTabs'

function stepUnlessModal(step: (direction: 1 | -1) => void, direction: 1 | -1) {
  if (!document.querySelector('dialog[open], [aria-modal="true"]')) {
    step(direction)
  }
}

export default function App() {
  const pathname = usePathname()
  const me = useMe()
  const reviewId = reviewIdFromPath(pathname)
  const pullRequestUrl = pullRequestUrlFromPath(pathname)
  const inAppTabs = !useTabbedDisplay()
  const tabs = useReviewTabs(reviewId, inAppTabs)
  const dropping = useTabDropInWindow(inAppTabs ? tabs.drop : null, tabs.list.tabs.length)
  const showTabs = inAppTabs && (tabs.list.tabs.length > 0 || tabs.list.closed.length > 0 || dropping)
  useKeyboardShortcuts(showTabs ? { '[': () => { stepUnlessModal(tabs.step, -1) }, ']': () => { stepUnlessModal(tabs.step, 1) } } : {})

  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width="22" height="22" />
          bussola
        </Link>
        {showTabs ? <ReviewTabs list={tabs.list} activeId={reviewId} onClose={tabs.close} onReopen={tabs.reopen} onDrop={tabs.drop} groups={tabs.groups} dropping={dropping} /> : <span className="spacer" />}
        {me.data && <span className="who" title={me.data.email}>{me.data.name}</span>}
        <SettingsButton />
      </header>
      <SignedOutNotice />
      <UpdateNotice />
      {reviewId !== null ? (
        <ReviewRoute key={reviewId} reviewId={reviewId} />
      ) : pullRequestUrl ? (
        <OpenPullRequestRoute key={pullRequestUrl} url={pullRequestUrl} />
      ) : (
        <HomePage />
      )}
    </div>
  )
}
