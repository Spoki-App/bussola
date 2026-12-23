import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useDeferredValue, useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'

import { describeError } from '../api/client'
import { useDescriptions } from '../api/descriptions'
import { useGitHubSync, useReceive, useSync } from '../api/forge'
import { unitsQuery, useApprove, useFinishReview, useReview, useUnits } from '../api/hooks'
import { useLineLength } from '../api/lineLength'
import type { DiffRow, MergeResult, ReviewDetail, ReviewSubmitResult, SyncResult, Unit, UnitDescription, UnitDiff, UnitFilter } from '../api/types'
import { AiChat } from '../components/AiChat'
import { AiReview } from '../components/AiReview'
import { CourseStrip, ErrorNote } from '../components/Badges'
import { BulkActionBar } from '../components/BulkActionBar'
import { CommentChecks } from '../components/CommentChecks'
import { CopyLinkButton } from '../components/CopyLinkButton'
import { DiffLayoutSwitch } from '../components/DiffLayoutPanel'
import { ExternalLink } from '../components/ExternalLink'
import { FileTree } from '../components/FileTree'
import { AutoSyncSwitch } from '../components/AutoSyncToggle'
import { GitHubSyncStatus } from '../components/GitHubSyncStatus'
import { Icon, IconButton } from '../components/IconButton'
import { LinkPullRequest } from '../components/LinkPullRequest'
import { MergeDialog } from '../components/MergeDialog'
import { PullApprovalBadge } from '../components/PullApproval'
import { PullRequestDescription } from '../components/PullRequestDescription'
import { RateImpact } from '../components/RateImpact'
import { ReviewTitle } from '../components/ReviewTitle'
import { SubmitReview } from '../components/SubmitReviewDialog'
import { PublishSummary, SyncSummary } from '../components/SyncSummary'
import { UnitCard, type CommentTarget, type UnitActions } from '../components/UnitCard'
import { UnitTree } from '../components/UnitTree'
import { UnitWidthButton } from '../components/UnitWidthPanel'
import { useAiReview } from '../hooks/useAiReview'
import { useAutoReceive } from '../hooks/useAutoReceive'
import { useCodeNavigation, type CodeTarget } from '../hooks/useCodeNavigation'
import { useCommentChecks, type CommentChecksState } from '../hooks/useCommentChecks'
import { useExpandablePanel } from '../hooks/useExpandablePanel'
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts'
import { useRateImpact } from '../hooks/useRateImpact'
import { Link } from '../Link'
import { navigate } from '../navigation'
import { AskAiContext, withSnippet, type ChatSnippetDraft } from '../review/askAi'
import { CommentChecksContext } from '../review/commentChecks'
import { buildFileTree, filesInOrder } from '../review/fileTree'
import { IMPACT_FILTER_LABELS, UNIT_ORDER_LABELS, byImpact, matchesImpact, type ImpactFilter, type UnitOrder } from '../review/impact'
import {
  LinkScrollContext,
  createLinkScroll,
  followLink,
  scrollToElement,
  unitElementId,
  withoutLinkFocus,
  type FocusTarget,
  type PendingLink,
} from '../review/linkFocus'
import { ReviewLinkContext, reviewLinkMaker } from '../review/reviewLink'
import { reviewPageTitle } from '../review/reviewName'
import { pullApproval } from '../review/pullApproval'
import { SUBMIT_STEPS, submittedMessage, type SubmitStep } from '../review/submitReview'
import { autoReceivedMessage, receivedMessage } from '../review/sync'
import { buildUnitTree, unitsInOrder } from '../review/unitTree'
import { filterGroups, matchesUnitQuery } from '../review/unitSearch'
import { readStored, writeStored } from '../settings/storage'
import { unitColumns, useUnitWidth } from '../settings/unitWidth'
import { mayModifyLines } from '../settings/diffLayout'
import { useViewType } from '../hooks/useDiffLayout'
import { FILTER_LABELS, STATE_LABELS, STATE_ORDER, clampIndex, focusedPosition, groupByFile, loadUnitFilter, nextTodoIndex, progressPercent, saveUnitFilter, shortSha } from '../review/logic'
import { formatDateTime } from '../review/dates'
import { plural } from '../review/text'
import { Segmented } from '../components/Segmented'
import { SelectionCheckbox } from '../components/SelectionCheckbox'
import { useBulkActions } from '../hooks/useBulkActions'
import { useEscapeKey } from '../hooks/useEscapeKey'
import { NO_UNITS_SELECTED, checkState, clickUnit, selectedIn, unitIdsOf, withUnits, type CheckState, type UnitSelection } from '../review/unitSelection'

export interface ReviewExtensions {
  onComment?: (target: CommentTarget) => void
  onCommentSelectEnd?: () => void
  renderWidgets?: (unit: Unit, diff: UnitDiff, changeKeyOf: (row: DiffRow) => string | undefined) => Record<string, ReactNode>
  renderGutterMarkers?: (unit: Unit, diff: UnitDiff, changeKeyOf: (row: DiffRow) => string | undefined) => Record<string, ReactNode>
  highlightRows?: (unit: Unit, diff: UnitDiff) => ReadonlySet<string> | undefined
  unitLabels?: (unit: Unit) => ReactNode
  fileActions?: (path: string) => ReactNode
  sidePanel?: { label: string; count: number; content: ReactNode }
  link?: PendingLink
}

interface Props {
  reviewId: number
  extensions?: ReviewExtensions
  initialFocusedId?: number | null
  onFocusChange?: (unitId: number | null) => void
}

const WIDE_LAYOUT_PX = 1400
const NO_RATINGS: ReadonlyMap<number, UnitDescription> = new Map()
const FILES_HIDDEN_KEY = 'bussola.filesHidden'
const PANEL_HIDDEN_KEY = 'bussola.sidePanelHidden'
const PANEL_TAB_KEY = 'bussola.sidePanelTab'

type PanelTab = 'conversation' | 'chat'

const PANEL_TABS: Record<PanelTab, string> = { conversation: 'Conversation', chat: 'AI chat' }

function loadPanelHidden(): boolean {
  const stored = readStored(PANEL_HIDDEN_KEY)
  return stored === null ? window.innerWidth < WIDE_LAYOUT_PX : stored === 'true'
}

const SYNC_TITLE =
  'Fetch the branch from its remote and record any new commits as a new revision. If the review is linked to a GitHub pull request, also bring in its comments and send your unsent comments as one review.'
const PULL_SYNC_TITLE = 'Download the latest commits and comments of the pull request from GitHub, record any new commits as a new revision, then send your unsent comments as one review.'
const MARK_TITLE = 'Remember this point. The "Since my last review" filter will then show only what changes after now. Nothing is approved or closed.'

function syncLabel(review: ReviewDetail, pending: boolean): string {
  if (pending) {
    return 'Syncing...'
  }
  return review.pull_request && review.unsent_comments > 0 ? `Sync \u00b7 ${String(review.unsent_comments)} to send` : 'Sync'
}

function mergedMessage(result: MergeResult): string {
  if (result.enqueued) {
    return 'Pull request added to the merge queue. GitHub merges it once the queue checks pass.'
  }
  return result.branch_deleted ? 'Pull request merged and its branch deleted.' : 'Pull request merged.'
}

function ReviewHeader({ review, commentChecks, shortcutsOff }: { review: ReviewDetail; commentChecks: CommentChecksState; shortcutsOff: boolean }) {
  const isPullRequest = review.pull_request !== null
  const makeLink = reviewLinkMaker(review.pull_request?.url)
  const [message, setMessage] = useState<string | null>(null)
  const [synced, setSynced] = useState<SyncResult | null>(null)
  const [merging, setMerging] = useState(false)
  const [merged, setMerged] = useState<MergeResult | null>(null)
  const sync = useSync(review.id)
  const receive = useReceive(review.id)
  const finish = useFinishReview(review.id)
  const revision = review.latest_revision
  const approval = pullApproval(review)
  const [submitted, setSubmitted] = useState<{ result: ReviewSubmitResult; step: SubmitStep } | null>(null)
  const conversation = useGitHubSync(review.id, isPullRequest ? revision?.head_sha : undefined).data
  const autoReceive = useAutoReceive({
    review,
    conversation,
    manualBusy: sync.isPending || receive.isPending,
    onReceived: (result) => {
      setSynced(null)
      setSubmitted(null)
      setMessage(autoReceivedMessage(result, review.unsent_comments))
    },
  })

  const runSync = () => {
    if (receive.isPending || autoReceive.pending) {
      return
    }
    setMessage(null)
    setSubmitted(null)
    receive.reset()
    sync.mutate(undefined, { onSuccess: setSynced })
  }
  const runReceive = () => {
    if (autoReceive.pending) {
      return
    }
    setSynced(null)
    setSubmitted(null)
    sync.reset()
    receive.mutate(undefined, { onSuccess: (result) => { setMessage(receivedMessage(result)) } })
  }
  const onSubmitted = (result: ReviewSubmitResult) => {
    const toStep = (step: SubmitStep) => { setSubmitted((current) => current && { ...current, step }) }
    setSynced(null)
    setMessage(null)
    if (result.published.stopped) {
      setSubmitted({ result, step: 'stopped' })
      return
    }
    setSubmitted({ result, step: 'syncing' })
    void sync.mutateAsync(undefined).then(
      (syncResult) => {
        setSynced(syncResult)
        if (syncResult.refresh.warning) {
          toStep('sync-failed')
          return
        }
        toStep('finishing')
        void finish.mutateAsync(undefined).then(() => { toStep('done') }, () => { toStep('finish-failed') })
      },
      () => { toStep('sync-failed') },
    )
  }
  useKeyboardShortcuts(shortcutsOff ? {} : { r: runSync })
  const busy = sync.isPending || receive.isPending || autoReceive.pending
  const needsLink = synced !== null && !isPullRequest && synced.unsent_comments > 0

  return (
    <header className="review-header">
      <title>{reviewPageTitle(review)}</title>
      <div className="review-title">
        <Link to="/" className="crumb">
          {review.repo_name}
        </Link>
        <h1>
          <ReviewTitle review={review} />
          {approval && <PullApprovalBadge approval={approval} />}
        </h1>
        {review.pull_request?.url && (
          <p className="meta">
            <ExternalLink href={review.pull_request.url}>
              View on GitHub
            </ExternalLink>
            {review.pull_request.author && <span>{`by ${review.pull_request.author}`}</span>}
            {makeLink && <CopyLinkButton link={makeLink()} label="Copy a bussola:// link to this review" text="Copy bussola link" className="link" />}
          </p>
        )}
        {isPullRequest && <GitHubSyncStatus reviewId={review.id} headSha={revision?.head_sha} unsentComments={review.unsent_comments} busy={busy} onReceive={runReceive} auto={autoReceive.status} />}
        {revision && (
          <p className="meta">
            <span>{`Revision ${String(revision.number)}`}</span>
            <code>{shortSha(revision.head_sha)}</code>
            <span>{`checked ${formatDateTime(revision.created_at)}`}</span>
            <span>{review.last_session_at ? `marked as reviewed ${formatDateTime(review.last_session_at)}` : 'not marked as reviewed yet'}</span>
          </p>
        )}
      </div>
      <div className="review-actions">
        {isPullRequest && <AutoSyncSwitch reviewId={review.id} />}
        <button type="button" onClick={runSync} disabled={busy} title={`${review.pull_request_review ? PULL_SYNC_TITLE : SYNC_TITLE} Shortcut: r`}>
          {syncLabel(review, sync.isPending)}
        </button>
        {isPullRequest && <SubmitReview reviewId={review.id} revisionId={revision?.id} pendingComments={review.unsent_comments} onSubmitted={onSubmitted} />}
        <button
          type="button"
          className="primary"
          title={MARK_TITLE}
          disabled={finish.isPending}
          onClick={() => {
            finish.mutate(undefined, {
              onSuccess: () => {
                setSynced(null)
                setSubmitted(null)
                setMessage('Marked as reviewed. "Since my last review" now shows only what changes after this point.')
              },
            })
          }}
        >
          Mark as reviewed
        </button>
        {review.pull_request?.state === 'OPEN' && (
          <button type="button" aria-haspopup="dialog" onClick={() => { setMerging(true) }}>
            Merge
          </button>
        )}
      </div>
      {message && <p className="notice">{message}</p>}
      {synced && <SyncSummary result={synced} />}
      {submitted && <PublishSummary message={`${submittedMessage(submitted.result)} ${SUBMIT_STEPS[submitted.step]}`} published={submitted.result.published} />}
      {isPullRequest && <CommentChecks review={review} state={commentChecks} />}
      {merging && <MergeDialog reviewId={review.id} onMerged={setMerged} onClose={() => { setMerging(false) }} />}
      {merged && (
        <PublishSummary
          message={mergedMessage(merged)}
          published={null}
          problems={merged.branch_error ? [merged.branch_error] : []}
        />
      )}
      {needsLink && <LinkPullRequest reviewId={review.id} unsent={synced.unsent_comments} onLinked={runSync} />}
      {(sync.error ?? receive.error ?? finish.error) && <ErrorNote message={describeError(sync.error ?? receive.error ?? finish.error)} />}
    </header>
  )
}

export function ReviewPage({ reviewId, extensions = {}, initialFocusedId = null, onFocusChange }: Props) {
  const review = useReview(reviewId)
  const [filter, setFilter] = useState<UnitFilter>(loadUnitFilter)
  const revisionId = review.data?.latest_revision?.id
  const units = useUnits(reviewId, revisionId, filter)
  const lineLength = useLineLength(reviewId, revisionId)
  const columns = unitColumns(useUnitWidth(), lineLength.data)
  const splitColumn = useViewType(mayModifyLines(units.data ?? [])) === 'split'
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [impactFilter, setImpactFilter] = useState<ImpactFilter>('all')
  const [order, setOrder] = useState<UnitOrder>('files')
  const rating = useRateImpact(reviewId)
  const aiReview = useAiReview(reviewId)
  const commentChecks = useCommentChecks(reviewId, review.data)
  const descriptions = useDescriptions(reviewId, revisionId, rating.pending)
  const ratings = useMemo(() => new Map((descriptions.data ?? []).map((description) => [description.unit_id, description])), [descriptions.data])
  const ratingsInUse = impactFilter !== 'all' || order === 'impact' ? ratings : NO_RATINGS
  const fileGroups = useMemo(() => groupByFile(units.data ?? []), [units.data])
  const keepUnit = useCallback(
    (unit: Unit) => matchesUnitQuery(unit, deferredQuery) && matchesImpact(ratingsInUse.get(unit.id), impactFilter),
    [deferredQuery, ratingsInUse, impactFilter],
  )
  const fileTree = useMemo(() => buildFileTree(filterGroups(fileGroups, keepUnit)), [fileGroups, keepUnit])
  const groups = useMemo(() => {
    const files = filesInOrder(fileTree)
    return (order === 'impact' ? byImpact(files, ratingsInUse) : files).map((group) => ({ ...group, tree: buildUnitTree(group.units) }))
  }, [fileTree, order, ratingsInUse])
  const unitList = useMemo(() => groups.flatMap((group) => unitsInOrder(group.tree)), [groups])
  const shownUnits = useMemo(() => new Set(unitList.map((unit) => unit.id)), [unitList])
  const showAllUnits = () => {
    setFilter('all')
    setQuery('')
    setImpactFilter('all')
  }
  const queryClient = useQueryClient()
  const unitsListed = units.data !== undefined && !units.isPlaceholderData
  const shownOnceListed = async (unitId: number) => {
    if (query !== deferredQuery) {
      return false
    }
    if (unitsListed) {
      return shownUnits.has(unitId)
    }
    const listed = await queryClient.query({ ...unitsQuery(reviewId, revisionId, filter), staleTime: Infinity })
    return filterGroups(groupByFile(listed), keepUnit).some((group) => group.units.some((unit) => unit.id === unitId))
  }
  const navigation = useCodeNavigation(reviewId, revisionId, async (unitId) => {
    if (await shownOnceListed(unitId)) {
      return true
    }
    const allUnits = await queryClient.query({ ...unitsQuery(reviewId, revisionId, 'all'), staleTime: Infinity })
    if (!allUnits.some((unit) => unit.id === unitId)) {
      return false
    }
    showAllUnits()
    return true
  })
  const [focusedId, setFocusedId] = useState<number | null>(initialFocusedId)
  const reportFocus = useEffectEvent((unitId: number | null) => { onFocusChange?.(unitId) })
  useEffect(() => { reportFocus(focusedId) }, [focusedId])
  const actions = useRef(new Map<number, UnitActions>())
  const [panelHidden, setPanelHidden] = useState(loadPanelHidden)
  const { expanded: panelExpanded, expand: expandPanel, collapse: collapsePanel, columnRef: panelColumnRef, frameRef: panelFrameRef, triggerRef: panelTriggerRef, closeButtonRef: panelCloseRef, headerRef: panelHeaderRef, contentRef: panelContentRef, keepTabInside } = useExpandablePanel()
  const showCode = navigation.show
  const showCodeFromPanel = useCallback(
    (target: CodeTarget) => {
      if (target.unit_id !== null) {
        collapsePanel()
      }
      showCode(target)
    },
    [collapsePanel, showCode],
  )
  const leavePanelWindowFor = useEffectEvent((target: FocusTarget) => {
    if (target.unitId !== null) {
      collapsePanel()
    }
  })
  const [filesHidden, setFilesHidden] = useState(() => readStored(FILES_HIDDEN_KEY) === 'true')
  const [appliedLink, setAppliedLink] = useState<{ target: FocusTarget | null } | null>(null)
  const { link, sidePanel } = extensions
  const toggleFiles = () => {
    setFilesHidden(!filesHidden)
    writeStored(FILES_HIDDEN_KEY, String(!filesHidden))
  }
  const togglePanel = () => {
    setPanelHidden(!panelHidden)
    writeStored(PANEL_HIDDEN_KEY, String(!panelHidden))
  }
  const [panelTab, setPanelTab] = useState<PanelTab>(() => (readStored(PANEL_TAB_KEY) === 'chat' ? 'chat' : 'conversation'))
  const [chatSnippets, setChatSnippets] = useState<ChatSnippetDraft[]>([])
  const choosePanelTab = useCallback((tab: PanelTab) => {
    setPanelTab(tab)
    writeStored(PANEL_TAB_KEY, tab)
  }, [])
  const askAi = useCallback(
    (snippet: ChatSnippetDraft) => {
      setChatSnippets((current) => withSnippet(current, snippet))
      choosePanelTab('chat')
      setPanelHidden(false)
      writeStored(PANEL_HIDDEN_KEY, 'false')
    },
    [choosePanelTab],
  )

  const [seenLinkKey, setSeenLinkKey] = useState<string | null>(null)
  if (link === undefined && seenLinkKey !== null) {
    setSeenLinkKey(null)
  }
  const linkIsNew = link !== undefined && link.key !== seenLinkKey
  if (linkIsNew) {
    setSeenLinkKey(link.key)
    setAppliedLink(null)
    showAllUnits()
  }
  const linkPending = link !== undefined && !linkIsNew && appliedLink === null
  const viewChanged = filter !== 'all' || query !== '' || impactFilter !== 'all'
  const unitsUnavailable = review.isError || units.isError || review.data?.latest_revision === null
  const resolveLink = () => (link?.ready && units.data && !units.isPlaceholderData ? link.resolve(units.data) : undefined)
  const linkedTarget = !linkPending ? undefined : viewChanged || unitsUnavailable ? null : resolveLink()
  if (linkedTarget !== undefined) {
    setAppliedLink({ target: linkedTarget })
    if (linkedTarget?.unitId != null) {
      setFocusedId(linkedTarget.unitId)
    }
    setPanelHidden(panelHidden && linkedTarget?.unitId !== null)
  }
  const [linkScroll] = useState(createLinkScroll)
  const pullRequestUrl = review.data?.pull_request?.url
  const makeLink = useMemo(() => reviewLinkMaker(pullRequestUrl), [pullRequestUrl])
  const linkedTargetNow = appliedLink?.target
  useEffect(() => {
    if (appliedLink === null) {
      return undefined
    }
    const { pathname, search, hash } = window.location
    navigate(`${pathname}${withoutLinkFocus(search)}${hash}`, { replace: true })
    if (appliedLink.target === null) {
      return undefined
    }
    leavePanelWindowFor(appliedLink.target)
    linkScroll.start(appliedLink.target)
    const stop = followLink(linkScroll)
    return () => {
      stop()
      linkScroll.done()
    }
  }, [appliedLink, linkScroll])

  const focusUnit = useCallback((unitId: number) => {
    setFocusedId(unitId)
  }, [])

  const register = useCallback((unitId: number, unitActions: UnitActions | null) => {
    if (unitActions) {
      actions.current.set(unitId, unitActions)
    } else {
      actions.current.delete(unitId)
    }
  }, [])

  const focus = (index: number) => {
    const target = clampIndex(index, unitList.length)
    if (target < 0) {
      return
    }
    setFocusedId(unitList[target].id)
    scrollToElement(unitElementId(unitList[target].id))
  }
  const focusedIndex = focusedPosition(unitList, focusedId)
  const focusedUnit = focusedIndex < 0 ? undefined : unitList[focusedIndex]

  const [unitSelection, setUnitSelection] = useState<UnitSelection>(NO_UNITS_SELECTED)
  const [bulkNotice, setBulkNotice] = useState<string | null>(null)
  const unitsRevision = units.data && !units.isPlaceholderData ? revisionId : undefined
  const [selectionRevision, setSelectionRevision] = useState(unitsRevision)
  if (unitsRevision !== undefined && unitsRevision !== selectionRevision) {
    setSelectionRevision(unitsRevision)
    if (selectionRevision !== undefined && unitSelection.ids.size > 0) {
      setUnitSelection(NO_UNITS_SELECTED)
      setBulkNotice('A new revision arrived, so the selection was cleared.')
    }
  }
  const selectedUnits = useMemo(() => selectedIn(unitList, unitSelection), [unitList, unitSelection])
  const unitOrder = useRef<readonly number[]>([])
  useEffect(() => {
    unitOrder.current = unitList.map((unit) => unit.id)
  })
  const selectUnit = useCallback((unitId: number, checked: boolean, extend: boolean) => {
    setBulkNotice(null)
    setUnitSelection((current) => clickUnit(current, unitOrder.current, unitId, checked, extend))
  }, [])
  const selectUnits = useCallback((unitIds: readonly number[], checked: boolean) => {
    setBulkNotice(null)
    setUnitSelection((current) => withUnits(current, unitIds, checked))
  }, [])
  const clearSelection = useCallback(() => {
    setUnitSelection(NO_UNITS_SELECTED)
  }, [])
  const bulk = useBulkActions(reviewId, selectedUnits, (message) => {
    setUnitSelection(NO_UNITS_SELECTED)
    setBulkNotice(message)
  })
  useEscapeKey(selectedUnits.length > 0 && !panelExpanded ? clearSelection : null)

  useKeyboardShortcuts(panelExpanded ? { t: collapsePanel } : {
    j: () => { focus(focusedIndex + 1) },
    k: () => { focus(focusedIndex - 1) },
    n: () => {
      const next = nextTodoIndex(unitList, focusedIndex)
      if (next >= 0) {
        focus(next)
      }
    },
    a: () => {
      if (selectedUnits.length > 0) {
        bulk.approve()
      } else if (focusedUnit) {
        actions.current.get(focusedUnit.id)?.toggleApproval()
      }
    },
    x: () => { if (focusedUnit) selectUnit(focusedUnit.id, !unitSelection.ids.has(focusedUnit.id), false) },
    c: () => { if (focusedUnit) actions.current.get(focusedUnit.id)?.comment() },
    t: () => { if (sidePanel) togglePanel() },
  })

  if (review.isPending) {
    return <p className="page muted">Loading review...</p>
  }
  if (review.error) {
    return <ErrorNote message={describeError(review.error)} />
  }
  const data = review.data
  const percent = progressPercent(data)

  const unitControls = (
    <div className="unit-controls">
      <Segmented
        label="Filter units"
        labels={FILTER_LABELS}
        value={filter}
        onChange={(chosen) => {
          setFilter(chosen)
          saveUnitFilter(chosen)
        }}
      />
      <input
        type="search"
        className="unit-search"
        aria-label="Find units by module, name or path"
        placeholder="Find by module, name or path"
        value={query}
        onChange={(event) => { setQuery(event.target.value) }}
      />
      {(ratings.size > 0 || impactFilter !== 'all' || order !== 'files') && (
        <>
          <Segmented label="Filter units by impact" labels={IMPACT_FILTER_LABELS} value={impactFilter} onChange={setImpactFilter} />
          <Segmented label="Order units" labels={UNIT_ORDER_LABELS} value={order} onChange={setOrder} />
        </>
      )}
      <DiffLayoutSwitch />
      <UnitWidthButton lineLength={lineLength.data} />
    </div>
  )

  return (
    <div className={columns === undefined ? 'review-page full-width' : 'review-page fixed-width'}>
      <ReviewHeader review={data} commentChecks={commentChecks} shortcutsOff={panelExpanded} />
      <div className={`review-overview${data.pull_request ? ' with-description' : ''}`}>
        {data.pull_request && <PullRequestDescription pull={data.pull_request} />}
        <section className="review-summary">
          <div className="course-summary">
            <p className="course-total">
              <strong>{data.approved}</strong>
              {` of ${plural(data.total, 'unit')} approved`}
            </p>
            <CourseStrip counts={data.counts} percent={percent} label="Review progress" />
            <ul className="legend">
              {STATE_ORDER.filter((state) => data.counts[state] > 0).map((state) => (
                <li key={state} className={`state-${state}`}>{`${STATE_LABELS[state]} ${String(data.counts[state])}`}</li>
              ))}
              {data.open_threads > 0 && <li className="legend-threads">{plural(data.open_threads, 'open thread')}</li>}
            </ul>
          </div>
          {filesHidden && unitControls}
          <div className="summary-row">
            <p className="shortcuts muted">j / k move, n next to review, a approve or revoke (approve the selected units when some are selected), x select, Esc clear the selection, c comment, r sync, t show or hide the conversation, [ / ] previous or next tab. Click a line number to comment, compare or ask the AI; drag over line numbers or shift-click another to select several lines. Cmd or Ctrl+click a name to go to its definition or list its usages.</p>
            <div className="summary-actions">
              <RateImpact repoId={data.repo_id} rating={rating} />
              <AiReview reviewId={reviewId} repoId={data.repo_id} review={aiReview} onShowLine={navigation.show} />
            </div>
          </div>
        </section>
      </div>
      <CommentChecksContext value={commentChecks.checks}>
        <LinkScrollContext value={linkScroll}>
          <ReviewLinkContext value={makeLink}>
            <AskAiContext value={sidePanel ? askAi : null}>
              <div className={`review-layout${sidePanel ? (panelHidden ? ' panel-hidden' : ' with-panel') : ''}${filesHidden ? ' files-hidden' : ''}`}>
                <aside className="sidebar" aria-label="Files">
                  <div className="sidebar-header">
                    <button type="button" className="sidebar-toggle" aria-expanded={!filesHidden} aria-controls={filesHidden ? undefined : 'file-tree'} title={filesHidden ? 'Show files' : 'Hide files'} onClick={toggleFiles}>
                      <SidebarIcon />
                      {!filesHidden && <span>Files</span>}
                    </button>
                  </div>
                  {!filesHidden && (
                    <>
                      {unitControls}
                      <div id="file-tree">
                        <FileTree nodes={fileTree} activePath={focusedUnit?.path} onSelect={(path) => { scrollToElement(`file-${path}`) }} selection={{ selected: unitSelection.ids, onToggle: selectUnits }} />
                      </div>
                    </>
                  )}
                </aside>
                <main className={columns === undefined ? 'units' : 'units fixed-width'} style={{ '--unit-columns': columns, '--unit-sides': splitColumn ? 2 : 1, '--unit-gutters': splitColumn ? 1 : 2 } as CSSProperties}>
                  {units.error && <ErrorNote message={describeError(units.error)} />}
                  {units.data && unitList.length === 0 && <p className="muted">{emptyMessage(filter, deferredQuery, impactFilter, units.data.length)}</p>}
                  {groups.map((group) => (
                    <section key={group.path} id={`file-${group.path}`} className="file-section">
                      <FileHeader
                        reviewId={reviewId}
                        path={group.path}
                        oldPath={group.oldPath}
                        complete={group.complete}
                        actions={extensions.fileActions?.(group.path)}
                        selectState={checkState(unitIdsOf(group.units), unitSelection.ids)}
                        onSelect={(checked) => { selectUnits(unitIdsOf(group.units), checked) }}
                      />
                      <UnitTree
                        nodes={group.tree}
                        module={group.units.at(0)?.module ?? null}
                        renderUnit={(unit) => (
                          <UnitCard
                            key={unit.id}
                            reviewId={reviewId}
                            repoId={data.repo_id}
                            unit={unit}
                            focused={focusedUnit?.id === unit.id}
                            selected={unitSelection.ids.has(unit.id)}
                            onSelect={selectUnit}
                            onFocus={focusUnit}
                            register={register}
                            onComment={extensions.onComment}
                            onCommentSelectEnd={extensions.onCommentSelectEnd}
                            renderWidgets={extensions.renderWidgets}
                            renderGutterMarkers={extensions.renderGutterMarkers}
                            highlightRows={extensions.highlightRows}
                            unitLabels={extensions.unitLabels}
                            onNavigate={navigation.navigate}
                            canNavigate={navigation.canNavigate}
                            navigationTarget={navigation.target?.unitId === unit.id ? navigation.target : undefined}
                            linkedTarget={linkedTargetNow?.unitId === unit.id ? linkedTargetNow : undefined}
                          />
                        )}
                      />
                    </section>
                  ))}
                  <BulkActionBar count={selectedUnits.length} actions={bulk} notice={bulkNotice} onClear={clearSelection} onDismiss={() => { setBulkNotice(null) }} />
                </main>
                {sidePanel && (
                  <aside ref={panelColumnRef} className={panelExpanded ? 'side-panel expanded' : 'side-panel'} aria-label={sidePanel.label}>
                    {panelExpanded && <div className="side-panel-backdrop" aria-hidden="true" onMouseDown={(event) => { event.preventDefault() }} onClick={collapsePanel} />}
                    <div
                      ref={panelFrameRef}
                      className="side-panel-frame"
                      role={panelExpanded ? 'dialog' : undefined}
                      aria-modal={panelExpanded || undefined}
                      aria-label={panelExpanded ? sidePanel.label : undefined}
                      onKeyDown={keepTabInside}
                    >
                      <div ref={panelHeaderRef} className="side-panel-header">
                        {panelExpanded ? (
                          <button ref={panelCloseRef} type="button" className="link" title="Back to the column. Shortcut: Esc" onClick={collapsePanel}>
                            Close
                          </button>
                        ) : (
                          <>
                            {!panelHidden && (
                              <IconButton
                                ref={panelTriggerRef}
                                className="side-panel-expand"
                                label={`Expand ${sidePanel.label}`}
                                description="Open it in a wide window at full height"
                                icon={<ExpandIcon />}
                                onClick={expandPanel}
                              />
                            )}
                            <button
                              type="button"
                              className="sidebar-toggle"
                              aria-expanded={!panelHidden}
                              aria-controls="side-panel-content"
                              aria-label={panelHidden ? `Show ${sidePanel.label} (${String(sidePanel.count)} open)` : `Hide ${sidePanel.label}`}
                              title={`${panelHidden ? 'Show' : 'Hide'} ${sidePanel.label}. Shortcut: t`}
                              onClick={togglePanel}
                            >
                              <SidebarIcon side="right" />
                              {panelHidden && sidePanel.count > 0 && <span className="side-panel-count">{sidePanel.count}</span>}
                            </button>
                          </>
                        )}
                      </div>
                      <div ref={panelContentRef} id="side-panel-content" hidden={panelHidden}>
                        <Segmented label="Side panel" labels={PANEL_TABS} value={panelTab} onChange={choosePanelTab} />
                        {panelTab === 'chat' ? (
                          <AiChat reviewId={reviewId} repoId={data.repo_id} snippets={chatSnippets} onSnippetsChange={setChatSnippets} onShowLine={showCodeFromPanel} />
                        ) : (
                          sidePanel.content
                        )}
                      </div>
                    </div>
                  </aside>
                )}
              </div>
            </AskAiContext>
          </ReviewLinkContext>
        </LinkScrollContext>
      </CommentChecksContext>
      {navigation.element}
    </div>
  )
}

function emptyMessage(filter: UnitFilter, query: string, impactFilter: ImpactFilter, total: number): string {
  if (total > 0) {
    return impactFilter === 'all' || query.trim() ? `No units match "${query.trim()}".` : 'No units have this impact.'
  }
  if (filter === 'changed') {
    return 'None of the units you approved changed since.'
  }
  return filter === 'all' ? 'No changes between the branches.' : 'Nothing to review here.'
}

function ExpandIcon() {
  return (
    <Icon>
      <path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9" />
    </Icon>
  )
}

function SidebarIcon({ side = 'left' }: { side?: 'left' | 'right' }) {
  return (
    <svg className="tree-icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <path d={side === 'left' ? 'M6 2.5v11' : 'M10 2.5v11'} />
    </svg>
  )
}

interface FileHeaderProps {
  reviewId: number
  path: string
  oldPath: string | null
  complete: boolean
  actions?: ReactNode
  selectState: CheckState
  onSelect: (checked: boolean) => void
}

const FILE_HEADER_HEIGHT = '--file-header-height'

function FileHeader({ reviewId, path, oldPath, complete, actions, selectState, onSelect }: FileHeaderProps) {
  const approve = useApprove(reviewId)
  const header = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = header.current
    const section = element?.parentElement
    if (!element || !section) {
      return undefined
    }
    const measure = new ResizeObserver(() => {
      section.style.setProperty(FILE_HEADER_HEIGHT, `${String(element.offsetHeight)}px`)
    })
    measure.observe(element)
    return () => { measure.disconnect() }
  }, [])
  return (
    <div ref={header} className="file-header">
      <SelectionCheckbox state={selectState} label={`Select the units of ${path}`} onToggle={onSelect} />
      <h2>
        {oldPath && <span className="muted">{`${oldPath} → `}</span>}
        {path}
      </h2>
      <div className="file-actions">
        {actions}
        {!complete && (
          <button type="button" disabled={approve.isPending} onClick={() => { approve.mutate({ path }) }}>
            Approve file
          </button>
        )}
      </div>
    </div>
  )
}
