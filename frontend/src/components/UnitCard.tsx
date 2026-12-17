import { memo, useCallback, useContext, useEffect, useState, type CSSProperties, type ReactNode } from 'react'

import { describeError } from '../api/client'
import { useApprove, useRevoke, useRevokeSelections, useUnitDiff } from '../api/hooks'
import type { ApprovalAction, DiffMode, DiffRow, Unit, UnitDiff } from '../api/types'
import type { NavigationRequest } from '../api/navigation'
import type { NavigationClick, ScreenPoint, UnitTarget } from '../review/codeNavigation'
import { TARGET_ROW_SELECTOR, revealElement, unitElementId, useLinkedScroll, type FocusTarget } from '../review/linkFocus'
import { estimatedDiffLines, unitTitle } from '../review/logic'
import { ReviewLinkContext } from '../review/reviewLink'
import { useAiDescription } from '../hooks/useAiDescription'
import { useNearViewport } from '../hooks/useNearViewport'
import type { LineLink } from '../markdown/lineLinks'
import { dragSelection } from '../review/lineDrag'
import { approvedSelections, clickRow, NO_SELECTION, rowKey, selectionRanges, type LineSelection } from '../review/selection'
import { AiActionButton } from './AiActionButton'
import { AiDescription } from './AiDescription'
import { ErrorNote, ImpactBadge, KindBadge, StateBadge } from './Badges'
import { CopyLinkButton } from './CopyLinkButton'
import { DiffWrapButton } from './DiffWrapToggle'
import { Icon, IconButton } from './IconButton'
import { ImagePreview } from './ImagePreview'
import { QualifiedName } from './QualifiedName'
import { SelectionCheckbox } from './SelectionCheckbox'
import { UnitDiffView, type GutterSide, type TargetLine } from './UnitDiffView'

export interface UnitActions {
  toggleApproval: () => void
  comment: () => void
}

export interface CommentTarget {
  unit: Unit
  row: DiffRow
  side: GutterSide
  mode: DiffMode
  extend: boolean
  selecting: boolean
}

interface Props {
  reviewId: number
  repoId: number
  unit: Unit
  focused: boolean
  selected?: boolean
  onSelect?: (unitId: number, checked: boolean, extend: boolean) => void
  onFocus: (unitId: number) => void
  register: (unitId: number, actions: UnitActions | null) => void
  onComment?: (target: CommentTarget) => void
  onCommentSelectEnd?: () => void
  renderWidgets?: (unit: Unit, diff: UnitDiff, changeKeyOf: (row: DiffRow) => string | undefined) => Record<string, ReactNode>
  renderGutterMarkers?: (unit: Unit, diff: UnitDiff, changeKeyOf: (row: DiffRow) => string | undefined) => Record<string, ReactNode>
  highlightRows?: (unit: Unit, diff: UnitDiff) => ReadonlySet<string> | undefined
  unitLabels?: (unit: Unit) => ReactNode
  onNavigate?: (click: NavigationClick) => void
  canNavigate?: (request: NavigationRequest) => Promise<boolean>
  navigationTarget?: UnitTarget
  linkedTarget?: FocusTarget
}

const APPROVE_ACTIONS: Partial<Record<ApprovalAction, { label: string; icon: string }>> = {
  approve: { label: 'Approve', icon: 'M3 8.5l3.2 3L13 4.5' },
  approve_under_name: { label: 'Approve under this name', icon: 'M1.5 8.5l2.7 2.5L9 5.5M10.5 10.5h4M12.5 8.5l2 2-2 2' },
  confirm_removal: { label: 'Confirm removal', icon: 'M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.8 9h6.4l.8-9M6.75 7v4M9.25 7v4' },
}

const DESCRIBE_ICON = 'M7 2.5l1.3 3.5 3.2 1.2-3.2 1.3L7 12 5.7 8.5 2.5 7.2 5.7 6zM12.5 10v4M10.5 12h4'

function ActionIcon({ path }: { path: string }) {
  return (
    <Icon>
      <path d={path} />
    </Icon>
  )
}

const MODE_LABELS: Record<DiffMode, string> = { approved: 'Approved → current', reviewed: 'Reviewed → current', base: 'Base → head' }

function placeholderSize(unit: Unit, height: number | null): CSSProperties {
  return height === null ? ({ '--diff-placeholder-lines': estimatedDiffLines(unit) } as CSSProperties) : { height }
}

function targetLine(target: LineLink | undefined, linked: FocusTarget | undefined): TargetLine | undefined {
  if (target) {
    return { side: target.side === 'base' ? 'old' : 'new', line: target.line }
  }
  return linked?.line === undefined ? undefined : { side: 'new', line: linked.line, lastLine: linked.lastLine }
}

export const UnitCard = memo(function UnitCard({ reviewId, repoId, unit, focused, selected: checked = false, onSelect, onFocus, register, onComment, onCommentSelectEnd, renderWidgets, renderGutterMarkers, highlightRows, unitLabels, onNavigate, canNavigate, navigationTarget, linkedTarget }: Props) {
  const todo = unit.todo
  const [expanded, setExpanded] = useState(todo)
  const [wasTodo, setWasTodo] = useState(todo)
  if (todo !== wasTodo) {
    setWasTodo(todo)
    setExpanded(todo)
  }
  const [mode, setMode] = useState<DiffMode | undefined>(undefined)
  const [lineLink, setLineLink] = useState<LineLink | undefined>(undefined)
  const [seenTarget, setSeenTarget] = useState<UnitTarget | undefined>(undefined)
  const [seenLinked, setSeenLinked] = useState<FocusTarget | undefined>(undefined)
  const [linkedIsLatest, setLinkedIsLatest] = useState(false)
  if (linkedTarget !== seenLinked) {
    setSeenLinked(linkedTarget)
    setLinkedIsLatest(linkedTarget !== undefined)
  }
  if (navigationTarget !== seenTarget) {
    setSeenTarget(navigationTarget)
    setLineLink(undefined)
    setLinkedIsLatest(false)
    if (navigationTarget) {
      setExpanded(true)
    }
    if (navigationTarget?.side === 'base') {
      setMode('base')
    }
  }
  const [{ selected }, setSelection] = useState<LineSelection>(NO_SELECTION)
  const [edited, setEdited] = useState(false)
  const { ref: bodyRef, near, height: bodyHeight } = useNearViewport()
  const [linkHeld, setLinkHeld] = useState(false)
  const pinned = focused || linkHeld || edited || navigationTarget !== undefined || lineLink !== undefined || selected.size > 0
  const shown = near || pinned
  const diff = useUnitDiff(reviewId, unit, mode, expanded && shown)
  const { ref: linkedRef, linked } = useLinkedScroll<HTMLElement>(unitElementId(unit.id), unit.id, expanded && !diff.isPending)
  if (linked !== linkHeld) {
    setLinkHeld(linked)
  }
  const [selectionRows, setSelectionRows] = useState(diff.data?.rows)
  if (selectionRows !== diff.data?.rows) {
    setSelectionRows(diff.data?.rows)
    setSelection(NO_SELECTION)
  }
  if (linked && !expanded) {
    setExpanded(true)
  }
  const makeLink = useContext(ReviewLinkContext)
  const approve = useApprove(reviewId)
  const revoke = useRevoke(reviewId)
  const revokeSelections = useRevokeSelections(reviewId)
  const ai = useAiDescription(reviewId, unit)
  const [describeNotice, setDescribeNotice] = useState<string | null>(null)
  const rows = diff.data?.rows ?? []
  const busy = approve.isPending || revoke.isPending || revokeSelections.isPending
  const failure = approve.error ?? revoke.error ?? revokeSelections.error

  const clearSelection = () => {
    setSelection(NO_SELECTION)
  }
  const approveUnit = () => {
    approve.mutate({ unit_id: unit.id })
  }
  const approveSelection = () => {
    approve.mutate({ unit_id: unit.id, ...selectionRanges(rows, selected) }, { onSuccess: clearSelection })
  }
  const revokeUnit = () => {
    if (unit.approval_id) {
      revoke.mutate(unit.approval_id)
    }
  }
  const revokeRows = () => {
    revokeSelections.mutate(approvedSelections(rows))
  }
  const toggleApproval = () => {
    if (busy) {
      return
    }
    if (selected.size > 0) {
      approveSelection()
    } else if (unit.action === 'revoke') {
      revokeUnit()
    } else if (unit.action === 'revoke_lines') {
      revokeRows()
    } else if (unit.action !== 'none') {
      approveUnit()
    }
  }
  const commentOnFirstChange = () => {
    setExpanded(true)
    const row = rows.find((candidate) => candidate.change !== 'context') ?? rows.at(0)
    if (row && onComment && diff.data) {
      onComment({ unit, row, side: row.change === 'removed' ? 'old' : 'new', mode: diff.data.mode, extend: false, selecting: false })
    }
  }

  useEffect(() => {
    register(unit.id, { toggleApproval, comment: commentOnFirstChange })
    return () => {
      register(unit.id, null)
    }
  })

  const diffLoaded = diff.data !== undefined
  useEffect(() => {
    if (!navigationTarget) {
      return
    }
    onFocus(unit.id)
    const element = linkedRef.current?.querySelector(TARGET_ROW_SELECTOR) ?? linkedRef.current
    revealElement(element, 'center')
  }, [navigationTarget, diffLoaded, onFocus, unit.id, linkedRef])

  const showLine = useCallback((link: LineLink) => {
    if (link.path !== undefined && link.path !== unit.path) {
      return
    }
    setLineLink({ ...link })
    setLinkedIsLatest(false)
    if (link.side === 'base') {
      setMode('base')
    }
  }, [unit.path])
  useEffect(() => {
    if (lineLink) {
      revealElement(linkedRef.current?.querySelector(TARGET_ROW_SELECTOR), 'center')
    }
  }, [lineLink, diff.data, linkedRef])

  const requestFrom = (row: DiffRow, side: GutterSide, column: number): NavigationRequest | null => {
    const base = side === 'old'
    const line = base ? row.old_line : row.new_line
    if (line === null || (base && diff.data?.mode !== 'base')) {
      return null
    }
    return { path: base ? (unit.old_path ?? unit.path) : unit.path, side: base ? 'base' : 'head', line, column }
  }

  const navigateFrom =
    onNavigate &&
    ((row: DiffRow, side: GutterSide, column: number, point: ScreenPoint) => {
      const request = requestFrom(row, side, column)
      if (request) {
        onNavigate({ ...request, point })
      }
    })

  const canNavigateFrom =
    canNavigate &&
    ((row: DiffRow, side: GutterSide, column: number) => {
      const request = requestFrom(row, side, column)
      return request ? canNavigate(request) : Promise.resolve(false)
    })

  const onRowClick = (row: DiffRow, extend: boolean) => {
    setSelection((current) => clickRow(rows, current, rowKey(row), extend))
  }

  const onLineNumberClick = (row: DiffRow, side: GutterSide, extend: boolean) => {
    if (unit.row_approvable) {
      const key = rowKey(row)
      setSelection((current) => (extend ? dragSelection(rows, current, key) : { ...current, anchor: key }))
    }
    if (onComment && diff.data) {
      onComment({ unit, row, side, mode: diff.data.mode, extend, selecting: true })
    }
  }

  const earlierMode = diff.data?.available_modes.find((option) => option !== 'base')
  const approveAction = APPROVE_ACTIONS[unit.action]
  const canDescribe = !unit.binary && ai.loaded && !ai.description && !ai.pending

  return (
    <article id={unitElementId(unit.id)} ref={linkedRef} className={`unit-card state-${unit.state}${focused ? ' focused' : ''}${checked ? ' selected' : ''}`} onClick={() => { onFocus(unit.id) }}>
      <header className="unit-header">
        <div className="unit-heading">
          {onSelect && <SelectionCheckbox state={checked ? 'checked' : 'unchecked'} label={`Select ${unitTitle(unit)}`} onToggle={(next, extend) => { onSelect(unit.id, next, extend) }} />}
          <button type="button" className="disclosure" aria-expanded={expanded} aria-label={expanded ? 'Collapse unit' : 'Expand unit'} onClick={() => { setExpanded(!expanded) }}>
            {expanded ? '▾' : '▸'}
          </button>
          <KindBadge kind={unit.kind} />
          <QualifiedName module={unit.qualified_name ? unit.module : null} name={unitTitle(unit)} />
          {makeLink && unit.head_start !== null && <CopyLinkButton link={makeLink({ path: unit.path, line: unit.head_start })} label="Copy link to this unit" className="icon" />}
          <StateBadge state={unit.state} />
          {ai.rating && <ImpactBadge rating={ai.rating} />}
          {unit.change_type !== 'modified' && <span className="label">{unit.change_type}</span>}
          {unit.base_changed && <span className="label" title="The base changed since you approved this unit">base changed</span>}
          {unit.rows_total > 0 && <span className="label">{`${String(unit.rows_approved)}/${String(unit.rows_total)} lines approved`}</span>}
          {unit.open_threads > 0 && <span className={`label threads${unit.todo ? '' : ' warn'}`}>{`${String(unit.open_threads)} open thread${unit.open_threads > 1 ? 's' : ''}`}</span>}
          {unitLabels?.(unit)}
        </div>
        <div className="unit-actions">
          {canDescribe && (
            <AiActionButton
              repoId={repoId}
              label="Describe"
              title="Ask the AI provider what this unit does and what the change does to it"
              icon={<ActionIcon path={DESCRIBE_ICON} />}
              onNotice={setDescribeNotice}
              onRun={(target) => {
                setExpanded(true)
                ai.run(target, false)
              }}
            />
          )}
          <div className="unit-controls">
            {earlierMode && (
              <div className="segmented" role="group" aria-label="Diff mode">
                {[earlierMode, 'base' as const].map((option) => (
                  <button key={option} type="button" className={diff.data?.mode === option ? 'active' : ''} onClick={() => { setMode(option) }}>
                    {MODE_LABELS[option]}
                  </button>
                ))}
              </div>
            )}
            {selected.size > 0 && (
              <button type="button" className="approve" disabled={busy} onClick={approveSelection}>
                {`Approve selection (${String(selected.size)})`}
              </button>
            )}
            {unit.rows_approved > 0 && (
              <button type="button" disabled={busy || rows.length === 0} onClick={revokeRows}>
                Revoke lines
              </button>
            )}
            {unit.action === 'revoke' && (
              <button type="button" disabled={busy} onClick={revokeUnit}>
                Revoke
              </button>
            )}
          </div>
          {approveAction && (
            <IconButton label={approveAction.label} icon={<ActionIcon path={approveAction.icon} />} className={selected.size > 0 ? 'approve-quiet' : 'approve'} disabled={busy} onClick={approveUnit} />
          )}
        </div>
      </header>
      {failure && <ErrorNote message={describeError(failure)} />}
      {canDescribe && describeNotice && <ErrorNote message={describeNotice} />}
      {!expanded && (ai.pending || ai.error) && <AiDescription repoId={repoId} ai={ai} />}
      {expanded && !shown && <div ref={bodyRef} className="unit-body unit-body-placeholder" style={placeholderSize(unit, bodyHeight)} />}
      {expanded && shown && (
        <div ref={bodyRef} className="unit-body" onInput={() => { setEdited(true) }}>
          <AiDescription repoId={repoId} ai={ai} onLineLink={showLine} />
          {diff.data?.approved_text_unavailable && <p className="diff-note">The approved version is too large to keep, so only the base diff is available.</p>}
          {unit.row_approvable && unit.todo && <p className="hint">Click changed lines to select them, shift-click to extend or drag over the line numbers, then approve the selection.</p>}
          {diff.isPending && <p className="diff-note">Loading diff...</p>}
          {diff.error && <ErrorNote message={describeError(diff.error)} />}
          {unit.image && <ImagePreview reviewId={reviewId} unit={unit} />}
          {diff.data && !(unit.image && diff.data.binary) && (
            <UnitDiffView
              diff={diff.data}
              path={unit.path}
              selectable={unit.row_approvable}
              selected={selected}
              onRowClick={onRowClick}
              onLineNumberClick={onLineNumberClick}
              onLineSelectEnd={onCommentSelectEnd}
              highlighted={highlightRows?.(unit, diff.data)}
              onNavigate={navigateFrom}
              canNavigate={canNavigateFrom}
              target={targetLine(linkedIsLatest ? undefined : (lineLink ?? navigationTarget), linkedTarget)}
              widgets={renderWidgets ? (changeKeyOf) => renderWidgets(unit, diff.data, changeKeyOf) : undefined}
              gutterMarkers={renderGutterMarkers ? (changeKeyOf) => renderGutterMarkers(unit, diff.data, changeKeyOf) : undefined}
            />
          )}
        </div>
      )}
      {expanded && shown && diff.data && !diff.data.binary && (
        <div className="unit-tools">
          <DiffWrapButton />
        </div>
      )}
    </article>
  )
})
