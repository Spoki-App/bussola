import { describeError } from '../api/client'
import { useThreads } from '../api/threads'
import type { CommentCheck, ReviewDetail, Thread } from '../api/types'
import type { CommentChecksState } from '../hooks/useCommentChecks'
import { VERDICT_LABELS } from '../review/commentChecks'
import { showThread } from '../review/linkFocus'
import { plural } from '../review/text'
import { AiActionButton } from './AiActionButton'
import { ErrorNote } from './Badges'
import { Markdown } from './Markdown'
import { Spinner } from './Spinner'

const CHECK_TITLE = 'Ask the AI provider whether each of these comments still applies to the code now. It changes and sends no comment.'

export function CommentVerdictNote({ check }: { check: CommentCheck }) {
  return (
    <div className="comment-verdict">
      <span className={`badge verdict-${check.verdict}`}>{VERDICT_LABELS[check.verdict]}</span>
      <Markdown text={check.reason} media={false} />
    </div>
  )
}

function excerpt(threads: Thread[] | undefined, check: CommentCheck): string {
  const thread = threads?.find((candidate) => candidate.id === check.thread_id)
  const line = thread?.comments.find((comment) => comment.id === check.comment_id)?.body.trim().split('\n')[0]
  return line ?? 'Show the comment'
}

export function CommentChecks({ review, state }: { review: ReviewDetail; state: CommentChecksState }) {
  const threads = useThreads(review.id, review.latest_revision?.id)
  const count = review.comments_to_check.length
  if (count === 0) {
    return null
  }
  const checks = review.comments_to_check.flatMap((id) => state.checks.get(id) ?? [])
  const remaining = count - checks.length
  return (
    <section className="notice comment-checks" aria-label="Comments written before the latest commits">
      <div className="comment-checks-header">
        <span>{`${plural(count, 'comment')} not sent yet ${count === 1 ? 'was' : 'were'} written before the latest commits.`}</span>
        {state.pending ? (
          <>
            <span className="muted busy" role="status">
              <Spinner />
              Checking whether they are still relevant...
            </span>
            <button type="button" onClick={state.cancel}>
              Cancel
            </button>
          </>
        ) : (
          remaining > 0 && <AiActionButton repoId={review.repo_id} label={checks.length > 0 ? `Check the other ${String(remaining)} with AI` : 'Check with AI'} title={CHECK_TITLE} onRun={state.run} />
        )}
      </div>
      {!state.pending && state.error && <ErrorNote message={describeError(state.error)} />}
      {!state.pending && remaining > 0 && state.result?.error && <ErrorNote message={`${plural(state.result.failed, 'comment')} not checked: ${state.result.error}`} />}
      {checks.length > 0 && (
        <ul className="ai-review-findings">
          {checks.map((check) => (
            <li key={check.comment_id}>
              <button type="button" className="link" title="Show this comment in the review" onClick={() => { showThread(review.id, check.thread_id) }}>
                {excerpt(threads.data, check)}
              </button>
              <CommentVerdictNote check={check} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
