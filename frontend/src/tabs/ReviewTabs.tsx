import { useRef, useState, type DragEvent, type MouseEvent } from 'react'

import { Icon, IconButton } from '../components/IconButton'
import { Link } from '../Link'
import { navigate, reviewPath } from '../navigation'
import { carriesTab, dropIndex, endTabDrag, readDraggedTab, startTabDrag, type DraggedTab } from './tabDrag'
import { lastClosed, type ReviewTab, type TabList } from './tabList'

interface Props {
  list: TabList
  activeId: number | null
  onClose: (reviewId: number) => void
  onReopen: () => void
  onDrop: (dragged: DraggedTab, index: number) => void
  dropping?: boolean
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

function tabClass(active: boolean, index: number, dropAt: number | null, count: number): string {
  return [
    'review-tab',
    active ? 'active' : '',
    dropAt === index ? 'drop-before' : '',
    dropAt === count && index === count - 1 ? 'drop-after' : '',
  ].filter(Boolean).join(' ')
}

export function ReviewTabs({ list, activeId, onClose, onReopen, onDrop, dropping = false }: Props) {
  const reopenable = lastClosed(list)
  const strip = useRef<HTMLUListElement>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const count = list.tabs.length

  const indexAt = (x: number) => {
    const items = strip.current ? Array.from(strip.current.children) : []
    return dropIndex(items.map((item) => {
      const box = item.getBoundingClientRect()
      return box.left + box.width / 2
    }), x)
  }

  const dragOver = (event: DragEvent) => {
    if (!carriesTab(event.dataTransfer)) {
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropAt(indexAt(event.clientX))
  }

  const drop = (event: DragEvent) => {
    setDropAt(null)
    if (!carriesTab(event.dataTransfer)) {
      return
    }
    event.preventDefault()
    const dragged = readDraggedTab(event.dataTransfer)
    if (dragged) {
      onDrop(dragged, indexAt(event.clientX))
    }
  }

  return (
    <nav
      className={dropping || dropAt !== null ? 'review-tabs dropping' : 'review-tabs'}
      aria-label="Open reviews"
      onDragOver={dragOver}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
          setDropAt(null)
        }
      }}
      onDrop={drop}
    >
      <ul ref={strip}>
        {list.tabs.map((tab, index) => {
          const active = tab.reviewId === activeId
          const label = tabLabel(tab)
          return (
            <li key={tab.reviewId} className={tabClass(active, index, dropAt, count)}>
              <a
                href={reviewPath(tab.reviewId)}
                aria-current={active ? 'page' : undefined}
                title={label}
                onDragStart={(event) => { startTabDrag(event.dataTransfer, tab) }}
                onDragEnd={() => {
                  endTabDrag()
                  setDropAt(null)
                }}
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
