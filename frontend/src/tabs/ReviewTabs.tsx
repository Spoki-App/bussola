import type { MouseEvent } from 'react'

import { Icon, IconButton } from '../components/IconButton'
import { Link } from '../Link'
import { navigate, reviewPath } from '../navigation'
import { lastClosed, type ReviewTab, type TabList } from './tabList'

interface Props {
  list: TabList
  activeId: number | null
  onClose: (reviewId: number) => void
  onReopen: () => void
}

function tabLabel(tab: ReviewTab): string {
  return tab.label || `Review ${String(tab.reviewId)}`
}

function isPlainClick(event: MouseEvent): boolean {
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
}

function CloseIcon() {
  return (
    <Icon>
      <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
    </Icon>
  )
}

function NewTabIcon() {
  return (
    <Icon>
      <path d="M8 3.5v9M3.5 8h9" />
    </Icon>
  )
}

function ReopenIcon() {
  return (
    <Icon>
      <path d="M3.5 3v3.5H7M3.8 6.3A5 5 0 1 1 3 9" />
    </Icon>
  )
}

export function ReviewTabs({ list, activeId, onClose, onReopen }: Props) {
  const reopenable = lastClosed(list)
  return (
    <nav className="review-tabs" aria-label="Open reviews">
      <ul>
        {list.tabs.map((tab) => {
          const active = tab.reviewId === activeId
          const label = tabLabel(tab)
          return (
            <li key={tab.reviewId} className={active ? 'review-tab active' : 'review-tab'}>
              <a
                href={reviewPath(tab.reviewId)}
                aria-current={active ? 'page' : undefined}
                title={label}
                onClick={(event) => {
                  if (isPlainClick(event)) {
                    event.preventDefault()
                    if (!active) {
                      navigate(reviewPath(tab.reviewId))
                    }
                  }
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault()
                    onClose(tab.reviewId)
                  }
                }}
              >
                {label}
              </a>
              <IconButton className="review-tab-close" label={`Close ${label}`} icon={<CloseIcon />} onClick={() => { onClose(tab.reviewId) }} />
            </li>
          )
        })}
      </ul>
      <Link to="/" className="review-tab-new" label="Home page">
        <NewTabIcon />
      </Link>
      {reopenable && (
        <IconButton className="review-tab-reopen" label="Reopen closed tab" description={tabLabel(reopenable)} icon={<ReopenIcon />} onClick={onReopen} />
      )}
    </nav>
  )
}
