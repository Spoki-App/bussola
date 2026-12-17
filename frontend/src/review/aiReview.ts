import type { AiReviewLookup, AiReviewResult, AiReviewRun, AiReviewRunStatus, AiReviewStatus } from '../api/types'
import { formatDateTime } from './dates'
import { aiSource, plural } from './text'

export function aiReviewProgress(status: AiReviewStatus | null): string {
  if (!status?.running || status.phase === null) {
    return 'Starting the AI review...'
  }
  const count = `${String(status.done)} of ${plural(status.total, 'unit')}`
  const label = status.parts > 1 ? `AI review, part ${String(status.part)} of ${String(status.parts)}` : 'AI review'
  return status.lookups > 0 ? `${label}: ${count} reviewed, ${plural(status.lookups, 'code lookup')} so far...` : `${label}: ${count} reviewed...`
}

export const CANCEL_AI_REVIEW =
  'Stop the AI review now. What the finished parts found is kept; the part still running is lost, and the next AI review reviews its units.'


export function aiReviewSummary(result: AiReviewResult): string {
  const reviewed = `${plural(result.reviewed, 'unit')} reviewed, ${plural(result.findings, 'finding')} added as threads.`
  if (result.cancelled) {
    return `Cancelled, ${reviewed} The part that was still running is not kept: the next AI review reviews its units.`
  }
  if (result.reviewed === 0 && result.failed === 0) {
    return 'No unit changed since the last AI review.'
  }
  return result.failed === 0 ? reviewed : `${reviewed} ${plural(result.failed, 'unit')} could not be reviewed: ${result.error ?? 'unknown error'}`
}

export function aiReviewCoverage(status: AiReviewStatus | null): string | null {
  if (!status || status.reviewed_units === 0) {
    return null
  }
  return status.reviewed_units === status.units ? 'Every unit has an AI review.' : `${String(status.reviewed_units)} of ${plural(status.units, 'unit')} have an AI review.`
}

const RUN_STATUS_LABELS: Record<AiReviewRunStatus, string> = {
  running: 'Running',
  completed: 'Completed',
  cancelled: 'Cancelled',
  failed: 'Failed',
  interrupted: 'Interrupted, bussola stopped while it ran',
}

export function runLabel(run: AiReviewRun): string {
  return `${formatDateTime(run.started_at)}, ${RUN_STATUS_LABELS[run.status].toLowerCase()}`
}

export function runHeadline(run: AiReviewRun): string {
  const provider = aiSource(run.provider_label, run.model, run.effort)
  const kind = run.again ? 'Review again' : 'AI review'
  const counts = `${plural(run.reviewed, 'unit')} reviewed, ${plural(run.findings, 'finding')}${run.failed > 0 ? `, ${plural(run.failed, 'unit')} not reviewed` : ''}.`
  return `${RUN_STATUS_LABELS[run.status]}: ${kind} with ${provider}, started ${formatDateTime(run.started_at)}. ${counts}`
}

export function lookupCall(lookup: AiReviewLookup): string {
  const values = Object.entries(lookup.arguments).map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
  return `${lookup.tool}(${values.join(', ')})`
}
