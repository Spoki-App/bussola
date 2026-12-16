from dataclasses import dataclass

from bussola.errors import ConflictError, InvalidRequestError
from bussola.forge.base import ForgeAdapter, ForgeError
from bussola.forge.conversation import import_conversation
from bussola.forge.exchange import exchange_lock
from bussola.forge.heads import HeadMismatchError
from bussola.forge.publish import PublishResult, pending_comment_count, publish_comments
from bussola.forge.pulls import ForgeSession, is_pull_request_review, require_remote, same_repository, sync_review
from bussola.forge.viewed import ViewedResult, mark_approved_files_viewed
from bussola.git import GitError, GitRepo, InvalidRefError
from bussola.review.context import ReviewContext
from bussola.review.repos import open_repo, repo_name
from bussola.review.revisions import RefreshResult, fetch_review_remotes, refresh_review
from bussola.storage.models import ForgeLink, Repo, Reviewer
from bussola.storage.repositories import Store

FETCH_ERRORS = (ForgeError, GitError, InvalidRefError, InvalidRequestError, ConflictError)
PUBLISH_ERRORS = (ForgeError, ConflictError)


@dataclass(frozen=True)
class SyncResult:
    updated: int
    closed: int
    failed: list[str]


@dataclass(frozen=True)
class Refreshed:
    result: RefreshResult
    warning: str | None = None


@dataclass(frozen=True)
class SyncOutcome:
    refreshed: Refreshed
    published: PublishResult | None
    publish_error: str | None
    unsent_comments: int
    viewed: ViewedResult


def refresh_with_fetch(context: ReviewContext, adapter: ForgeAdapter, git_repo: GitRepo) -> Refreshed:
    fetched: RefreshResult | None = None
    warning = None
    try:
        fetched = fetch_and_refresh(context, adapter, git_repo)
    except FETCH_ERRORS as error:
        context.store.session.rollback()
        warning = f"Could not fetch ({error}). Checked the local branch instead."
    result = fetched or refresh_review(context.store, context.review, git_repo)
    context.store.commit()
    return Refreshed(result, warning)


def sync_and_publish(context: ReviewContext, adapter: ForgeAdapter, git_repo: GitRepo) -> SyncOutcome:
    refreshed = refresh_with_fetch(context, adapter, git_repo)
    revision = refreshed.result.revision
    published: PublishResult | None = None
    publish_error = None
    head_moved = False
    link = context.store.forge.link(context.review.id)
    if link is not None and pending_comment_count(context, revision) > 0:
        try:
            published = publish_comments(context, adapter, revision)
            context.store.commit()
        except PUBLISH_ERRORS as error:
            context.store.session.rollback()
            publish_error = str(error)
            head_moved = isinstance(error, HeadMismatchError)
    viewed = mark_approved_files_viewed(context, adapter, link, revision) if link is not None and not head_moved else ViewedResult()
    return SyncOutcome(refreshed, published, publish_error, pending_comment_count(context, revision), viewed)


def sync_pull_requests(session: ForgeSession, repo: Repo) -> SyncResult:
    return sync_links(session, session.store.forge.links_for_repo(repo.id))


def sync_links(session: ForgeSession, links: list[ForgeLink]) -> SyncResult:
    remote = require_remote(session.adapter, session.git_repo)
    updated, closed = 0, 0
    failed: list[str] = []
    for link in links:
        review = session.store.reviews.get_review(link.review_id)
        if review is None or not same_repository(link.repository, remote.repository):
            continue
        try:
            with exchange_lock(review.id):
                refreshed = fetch_and_refresh(ReviewContext(session.store, review, session.reviewer), session.adapter, session.git_repo)
                session.store.commit()
            if refreshed is None:
                closed += 1
            else:
                updated += 1
        except FETCH_ERRORS as error:
            failed.append(f"#{link.pr_number}: {error}")
    return SyncResult(updated, closed, failed)


def sync_all_pull_requests(store: Store, adapter: ForgeAdapter, reviewer: Reviewer) -> SyncResult:
    updated, closed = 0, 0
    failed: list[str] = []
    for repo in store.reviews.list_repos():
        links = store.forge.links_for_repo(repo.id)
        if not links:
            continue
        name = repo_name(repo)
        try:
            result = sync_links(ForgeSession(store, adapter, open_repo(repo), reviewer), links)
        except FETCH_ERRORS as error:
            store.session.rollback()
            failed.append(f"{name}: {error}")
            continue
        store.commit()
        updated += result.updated
        closed += result.closed
        failed.extend(f"{name} {failure}" for failure in result.failed)
    return SyncResult(updated, closed, failed)


def fetch_and_refresh(context: ReviewContext, adapter: ForgeAdapter, git_repo: GitRepo) -> RefreshResult | None:
    link = context.store.forge.link(context.review.id)
    if link is not None and is_pull_request_review(context.review):
        return sync_review(ForgeSession(context.store, adapter, git_repo, context.reviewer), context.review, link)
    fetch_review_remotes(git_repo, context.review)
    result = refresh_review(context.store, context.review, git_repo)
    if link is not None:
        import_conversation(context, adapter, link, result.revision)
    return result
