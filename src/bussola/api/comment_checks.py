from fastapi import APIRouter, Request

from bussola.ai.base import AiCancelledError
from bussola.ai.batch import BatchResult
from bussola.ai.config import AiOperation
from bussola.api.deps import ContextDep, repo_of, resolve_revision
from bussola.api.descriptions import ai_provider, ai_runner, code_limit
from bussola.api.schemas import AiCallIn, CommentCheckOut, CommentChecksOut
from bussola.api.state import app_state
from bussola.config import load_repo_config
from bussola.forge.publish import unsent_comments
from bussola.review.comment_checks import CommentCheck, check_comments, comments_to_check
from bussola.review.repos import open_repo
from bussola.review.review_tools import ReviewTools

router = APIRouter(tags=["comment-checks"])


@router.post("/reviews/{review_id}/comments/check")
def check_unsent_comments(context: ContextDep, body: AiCallIn, request: Request) -> CommentChecksOut:
    state = app_state(request)
    provider = ai_provider(state, context, body.target, AiOperation.REVIEW)
    revision = resolve_revision(context, None)
    to_check = comments_to_check(context, revision, unsent_comments(context, revision))
    threads = {item.unsent.comment.id: item.unsent.view.thread.id for item in to_check}
    git_repo = open_repo(repo_of(context))
    ignore = load_repo_config(git_repo.root).ignore
    snapshots = context.store.reviews.snapshots(revision.id)
    try:
        with state.ai_calls.start(body.call_id) as cancellation:
            tools = ReviewTools(git_repo, revision, snapshots, state.navigator, ignore, cancellation)
            outcome = check_comments(context, to_check, ai_runner(state, provider), tools, code_limit(state, provider))
    except AiCancelledError:
        outcome = BatchResult[str, CommentCheck](cancelled=True)
    return CommentChecksOut(
        revision_id=revision.id,
        checks=[
            CommentCheckOut(comment_id=comment_id, thread_id=threads[comment_id], verdict=check.verdict, reason=check.reason)
            for comment_id, check in outcome.results.items()
        ],
        failed=len(outcome.errors),
        cancelled=outcome.cancelled,
        error=outcome.stopped_by or next(iter(outcome.errors.values()), None),
    )
