import { useEffect, useId, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

import { useModalDialog } from '../hooks/useModalDialog'
import { setReviewAutoSync, useAutoSync } from '../settings/autoSync'
import { GROUP_COLORS, MAX_GROUP_NAME_LENGTH, groupOf, groupTitle, type TabGroup } from './tabGroups'
import type { ReviewTab, TabList } from './tabList'
import type { GroupActions } from './useReviewTabs'

export interface MenuPoint {
  x: number
  y: number
}

const VIEWPORT_MARGIN = 8
const STEPS: Record<string, number> = { ArrowDown: 1, ArrowUp: -1 }

function moveFocus(event: KeyboardEvent<HTMLDialogElement>) {
  const step = STEPS[event.key]
  if (!step || event.target instanceof HTMLInputElement) {
    return
  }
  event.preventDefault()
  const entries = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
  const current = entries.indexOf(document.activeElement as HTMLButtonElement)
  entries.at((current + step + entries.length) % entries.length)?.focus()
}

function Menu({ label, point, onClose, children }: { label: string; point: MenuPoint; onClose: () => void; children: ReactNode }) {
  const { ref, close } = useModalDialog()
  const [place, setPlace] = useState({ left: point.x, top: point.y })

  useEffect(() => {
    const box = ref.current?.getBoundingClientRect()
    if (box) {
      setPlace({
        left: Math.max(VIEWPORT_MARGIN, Math.min(point.x, window.innerWidth - box.width - VIEWPORT_MARGIN)),
        top: Math.max(VIEWPORT_MARGIN, Math.min(point.y, window.innerHeight - box.height - VIEWPORT_MARGIN)),
      })
    }
  }, [ref, point])

  const closeOutside = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === event.currentTarget) {
      event.preventDefault()
      close()
    }
  }

  return (
    <dialog ref={ref} className="tab-menu" aria-label={label} style={place} onClose={onClose} onKeyDown={moveFocus} onMouseDown={closeOutside} onContextMenu={closeOutside}>
      <div className="tab-menu-content">{children}</div>
    </dialog>
  )
}

export function GroupDot({ group }: { group: TabGroup }) {
  return <span className={`tab-group-dot group-${group.color}`} aria-hidden="true" />
}

interface TabMenuProps {
  list: TabList
  tab: ReviewTab
  label: string
  point: MenuPoint
  actions: GroupActions
  onGroupCreated: (groupId: string) => void
  onCloseTab: () => void
  onClose: () => void
}

export function TabMenu({ list, tab, label, point, actions, onGroupCreated, onCloseTab, onClose }: TabMenuProps) {
  const autoSync = useAutoSync(tab.reviewId)
  const own = groupOf(list, tab.group)
  const others = list.groups.filter((group) => group !== own)
  const choose = (action: () => void) => () => {
    onClose()
    action()
  }
  return (
    <Menu label={`Actions for ${label}`} point={point} onClose={onClose}>
      <button type="button" data-autofocus onClick={choose(() => { onGroupCreated(actions.create(tab.reviewId)) })}>Add to new group</button>
      {others.map((group) => (
        <button key={group.id} type="button" onClick={choose(() => { actions.assign(tab.reviewId, group.id) })}>
          <GroupDot group={group} />
          <span className="tab-menu-text">Add to {groupTitle(list, group)}</span>
        </button>
      ))}
      {own && <button type="button" onClick={choose(() => { actions.assign(tab.reviewId, null) })}>Remove from group</button>}
      <hr />
      {tab.status?.pullRequest && (
        <button type="button" onClick={choose(() => { setReviewAutoSync(tab.reviewId, !autoSync) })}>{`Turn ${autoSync ? 'off' : 'on'} auto-sync`}</button>
      )}
      <button type="button" onClick={choose(onCloseTab)}>Close tab</button>
    </Menu>
  )
}

interface GroupMenuProps {
  group: TabGroup
  title: string
  point: MenuPoint
  actions: GroupActions
  onClose: () => void
}

export function GroupMenu({ group, title, point, actions, onClose }: GroupMenuProps) {
  const colorName = useId()
  return (
    <Menu label={`Edit group ${title}`} point={point} onClose={onClose}>
      <input
        type="text"
        data-autofocus
        aria-label="Group name"
        placeholder="Name this group"
        maxLength={MAX_GROUP_NAME_LENGTH}
        value={group.name}
        onChange={(event) => { actions.change(group.id, { name: event.target.value }) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            onClose()
          }
        }}
      />
      <fieldset className="tab-group-colors" aria-label="Group color">
        {GROUP_COLORS.map((color) => (
          <input
            key={color}
            type="radio"
            name={colorName}
            className={`group-${color}`}
            aria-label={color}
            title={color}
            checked={group.color === color}
            onChange={() => { actions.change(group.id, { color }) }}
          />
        ))}
      </fieldset>
      <hr />
      <button type="button" onClick={() => { onClose(); actions.ungroup(group.id) }}>Ungroup</button>
      <button type="button" onClick={() => { onClose(); actions.close(group.id) }}>Close group</button>
    </Menu>
  )
}
