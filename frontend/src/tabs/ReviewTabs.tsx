import { useRef, useState, type DragEvent, type MouseEvent } from 'react'

import { CourseStrip } from '../components/Badges'
import { PullApprovalMark } from '../components/PullApproval'
import { Icon, IconButton } from '../components/IconButton'
import { Link } from '../Link'
import { navigate, reviewPath } from '../navigation'
import { carriesGroup, carriesTab, endTabDrag, readDragged, startGroupDrag, startTabDrag, type Dragged } from './tabDrag'
import { progressPercent } from '../review/logic'
import { plural } from '../review/text'
import { useAutoSync } from '../settings/autoSync'
import { barItems, dropSlot, type DropSlot, type GroupItem, type TabItem } from './tabBar'
import { groupOf, groupTitle, tabsIn, type TabPlace } from './tabGroups'
import { lastClosed, tabLabel, type TabList, type TabStatus } from './tabList'
import { GroupMenu, TabMenu, type MenuPoint } from './TabMenu'
import type { GroupActions } from './useReviewTabs'

interface Props {
  list: TabList
  activeId: number | null
  onClose: (reviewId: number) => void
  onReopen: () => void
  onDrop: (dragged: Dragged, place: TabPlace) => void
  groups: GroupActions
  dropping?: boolean
}

function isPlainClick(event: MouseEvent): boolean {
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
}

function syncNote(status: TabStatus): string | null {
  const reasons = [status.toSend > 0 ? `${plural(status.toSend, 'comment')} to send` : '', status.newCommits ? 'new commits on GitHub' : ''].filter(Boolean)
  return reasons.length > 0 ? `Needs a sync: ${reasons.join(', ')}` : null
}

const PULL_STATE_NOTES = { merged: 'Pull request merged', closed: 'Pull request closed' } as const

type FinishedState = keyof typeof PULL_STATE_NOTES

function finishedState(status: TabStatus | undefined): FinishedState | null {
  return status && status.pullState !== 'open' ? status.pullState : null
}

function PullStateMark({ state }: { state: FinishedState }) {
  const note = PULL_STATE_NOTES[state]
  return (
    <span className={`review-tab-mark pull-${state}`} role="img" aria-label={note} title={note}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="4.5" cy="3.5" r="1.6" />
        <circle cx="4.5" cy="12.5" r="1.6" />
        {state === 'merged' ? (
          <>
            <circle cx="11.5" cy="9" r="1.6" />
            <path d="M4.5 5.1v5.8M4.5 5.1c0 2.4 1.9 3.9 5.4 3.9" />
          </>
        ) : (
          <>
            <circle cx="11.5" cy="12.5" r="1.6" />
            <path d="M4.5 5.1v5.8M11.5 7.5v3.4M9.8 2.3l3.4 3.4M13.2 2.3l-3.4 3.4" />
          </>
        )}
      </svg>
    </span>
  )
}

const AUTO_SYNC_OFF = 'Auto-sync is off'

function TabMarks({ reviewId, status }: { reviewId: number; status: TabStatus }) {
  const autoSync = useAutoSync(reviewId)
  const threads = status.openThreads > 0 ? plural(status.openThreads, 'open thread') : null
  const sync = syncNote(status)
  const finished = finishedState(status)
  return (
    <>
      {finished && <PullStateMark state={finished} />}
      {status.approval && <PullApprovalMark approval={status.approval} />}
      {status.pullRequest && !finished && !autoSync && (
        <span className="review-tab-mark auto-sync-off" role="img" aria-label={AUTO_SYNC_OFF} title={AUTO_SYNC_OFF}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M5.5 3.5v9M10.5 3.5v9" />
          </svg>
        </span>
      )}
      {threads && (
        <span className="review-tab-mark threads" role="img" aria-label={threads} title={threads}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 3h11v7.5h-6L4.5 13v-2.5h-2z" />
          </svg>
        </span>
      )}
      {sync && (
        <span className="review-tab-mark sync" role="img" aria-label={sync} title={sync}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M12.5 6.5A4.7 4.7 0 0 0 4 5M3.5 9.5A4.7 4.7 0 0 0 12 11M4 2.5V5h2.5M12 13.5V11H9.5" />
          </svg>
        </span>
      )}
    </>
  )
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

function dropClass(slot: DropSlot | null, item: number): string {
  if (slot?.item !== item) {
    return ''
  }
  return `drop-${slot.side}${slot.place.group === null ? '' : ' drop-in-group'}`
}

function classes(...names: string[]): string {
  return names.filter(Boolean).join(' ')
}

type OpenMenu = { point: MenuPoint } & ({ reviewId: number } | { groupId: string })

export function ReviewTabs({ list, activeId, onClose, onReopen, onDrop, groups, dropping = false }: Props) {
  const reopenable = lastClosed(list)
  const strip = useRef<HTMLUListElement>(null)
  const [slot, setSlot] = useState<DropSlot | null>(null)
  const [menu, setMenu] = useState<OpenMenu | null>(null)
  const items = barItems(list)
  const menuTab = menu && 'reviewId' in menu ? list.tabs.find((tab) => tab.reviewId === menu.reviewId) : undefined
  const menuGroup = menu && 'groupId' in menu ? groupOf(list, menu.groupId) : undefined
  const closeMenu = () => { setMenu(null) }

  const slotAt = (event: DragEvent) => {
    const spans = strip.current ? Array.from(strip.current.children, (item) => item.getBoundingClientRect()) : []
    return dropSlot(items, spans, event.clientX, carriesGroup(event.dataTransfer))
  }

  const dragOver = (event: DragEvent) => {
    if (!carriesTab(event.dataTransfer)) {
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setSlot(slotAt(event))
  }

  const drop = (event: DragEvent) => {
    setSlot(null)
    if (!carriesTab(event.dataTransfer)) {
      return
    }
    event.preventDefault()
    const dragged = readDragged(event.dataTransfer)
    if (dragged) {
      onDrop(dragged, slotAt(event)?.place ?? { index: 0, group: null })
    }
  }

  const endDrag = () => {
    endTabDrag()
    setSlot(null)
  }

  const groupLabel = ({ group, count }: GroupItem, position: number) => {
    const title = groupTitle(list, group)
    const details = `${title}, ${plural(count, 'tab')}`
    return (
      <li
        key={group.id}
        className={classes('review-tab-group', `group-${group.color}`, group.collapsed ? 'collapsed' : '', dropClass(slot, position))}
        draggable
        onDragStart={(event) => { startGroupDrag(event.dataTransfer, group, tabsIn(list, group.id)) }}
        onDragEnd={endDrag}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenu({ groupId: group.id, point: { x: event.clientX, y: event.clientY } })
        }}
      >
        <button
          type="button"
          aria-expanded={!group.collapsed}
          aria-label={`Group ${details}`}
          title={details}
          onClick={() => { groups.change(group.id, { collapsed: !group.collapsed }) }}
        >
          {group.name}
        </button>
      </li>
    )
  }

  const reviewTab = ({ tab, group }: TabItem, position: number) => {
    const active = tab.reviewId === activeId
    const label = tabLabel(tab)
    const finished = finishedState(tab.status)
    return (
      <li
        key={tab.reviewId}
        className={classes('review-tab', active ? 'active' : '', group ? `grouped group-${group.color}` : '', finished ? 'pull-finished' : '', dropClass(slot, position))}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenu({ reviewId: tab.reviewId, point: { x: event.clientX, y: event.clientY } })
        }}
      >
        <a
          href={reviewPath(tab.reviewId)}
          aria-current={active ? 'page' : undefined}
          title={finished ? `${label}\n${PULL_STATE_NOTES[finished]}` : label}
          onDragStart={(event) => { startTabDrag(event.dataTransfer, tab) }}
          onDragEnd={endDrag}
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
        {tab.status && <TabMarks reviewId={tab.reviewId} status={tab.status} />}
        <IconButton className="review-tab-close" label={`Close ${label}`} icon={<CloseIcon />} onClick={() => { onClose(tab.reviewId) }} />
        {tab.status && (
          <CourseStrip
            counts={tab.status.counts}
            percent={progressPercent(tab.status)}
            label={`Progress of ${label}`}
            line
          />
        )}
      </li>
    )
  }

  return (
    <nav
      className={dropping || slot !== null ? 'review-tabs dropping' : 'review-tabs'}
      aria-label="Open reviews"
      onDragOver={dragOver}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
          setSlot(null)
        }
      }}
      onDrop={drop}
    >
      <ul ref={strip}>
        {items.map((item, position) => (item.kind === 'group' ? groupLabel(item, position) : reviewTab(item, position)))}
      </ul>
      <Link to="/" className="review-tab-new" label="Home page">
        <NewTabIcon />
      </Link>
      {reopenable && (
        <IconButton className="review-tab-reopen" label="Reopen closed tab" description={tabLabel(reopenable)} icon={<ReopenIcon />} onClick={onReopen} />
      )}
      {menu && menuTab && (
        <TabMenu
          key={menuTab.reviewId}
          list={list}
          tab={menuTab}
          label={tabLabel(menuTab)}
          point={menu.point}
          actions={groups}
          onGroupCreated={(groupId) => { setMenu({ groupId, point: menu.point }) }}
          onCloseTab={() => { onClose(menuTab.reviewId) }}
          onClose={closeMenu}
        />
      )}
      {menu && menuGroup && (
        <GroupMenu key={menuGroup.id} group={menuGroup} title={groupTitle(list, menuGroup)} point={menu.point} actions={groups} onClose={closeMenu} />
      )}
    </nav>
  )
}
