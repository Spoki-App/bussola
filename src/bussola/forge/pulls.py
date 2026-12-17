from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from pathlib import Path

from bussola.errors import ConflictError, InvalidRequestError, NotFoundError
from bussola.forge.base import ForgeAdapter, ForgeStatus, PullRequest
from bussola.forge.conversation import import_conversation
from bussola.git import GitError, GitRepo
from bussola.git.repo import DEFAULT_REMOTE
from bussola.review.context import ReviewContext
from bussola.review.repos import register_repo
from bussola.review.revisions import RefreshResult, refresh_review
from bussola.storage.models import ForgeLink, Repo, Review, Reviewer, utcnow
from bussola.storage.repositories import Store

PULL_REF_PREFIX = "refs/bussola/pull/"
BRANCH_REF_PREFIX = "refs/bussola/pull-branch/"
OPEN_STATE = "OPEN"
MERGED_STATE = "MERGED"
MISSING_HEAD_MESSAGE = "GitHub has no head ref for this pull request; push a new commit to its branch and retry"


class PullRequestFetchError(GitError):
    pass


class MissingPullHeadError(InvalidRequestError):
    code = "missing_pull_head"


class NoLocalCloneError(NotFoundError):
    code = "no_local_clone"


@dataclass(frozen=True)
class GitHubRemote:
    remote: str
    repository: str


@dataclass(frozen=True)
class PullRequestRow:
    pull: PullRequest
    review_id: int | None


@dataclass(frozen=True)
class PullRequestList:
    status: ForgeStatus
    repository: str | None
    pulls: list[PullRequestRow] = field(default_factory=list)


@dataclass(frozen=True)
class ConversationSync:
    changes: int
    new_commits: bool
    state: str


def find_repo_for(store: Store, adapter: ForgeAdapter, repository: str, candidates: Callable[[], Iterable[Path]]) -> Repo:
    for repo in store.reviews.list_repos():
        if _is_clone_of(adapter, Path(repo.path), repository):
            return repo
    for path in candidates():
        if _is_clone_of(adapter, path, repository):
            return register_repo(store, path)
    raise NoLocalCloneError(f"No local clone of github.com/{repository} was found. Add its folder as a repository first.")


def _is_clone_of(adapter: ForgeAdapter, path: Path, repository: str) -> bool:
    try:
        return github_remote(adapter, GitRepo(path), repository) is not None
    except (GitError, OSError):
        return False


def is_pull_request_review(review: Review) -> bool:
    return review.head_ref.startswith(PULL_REF_PREFIX)


def pull_ref(number: int) -> str:
    return f"{PULL_REF_PREFIX}{number}"


def github_remote(adapter: ForgeAdapter, git_repo: GitRepo, repository: str | None = None) -> GitHubRemote | None:
    remotes = git_repo.remotes()
    ordered = sorted(remotes, key=lambda name: name != DEFAULT_REMOTE)
    for remote in ordered:
        url = git_repo.remote_url(remote)
        found = adapter.repository_for(url) if url else None
        if found is not None and (repository is None or found.lower() == repository.lower()):
            return GitHubRemote(remote, found)
    return None


def list_pull_requests(store: Store, adapter: ForgeAdapter, git_repo: GitRepo, repo: Repo) -> PullRequestList:
    status = adapter.status()
    remote = github_remote(adapter, git_repo)
    if remote is None or not status.authenticated:
        return PullRequestList(status, remote.repository if remote else None)
    reviews = {link.pr_number: link.review_id for link in store.forge.links_for_repo(repo.id) if same_repository(link.repository, remote.repository)}
    pulls = [PullRequestRow(pull, reviews.get(pull.number)) for pull in adapter.open_pull_requests(remote.repository)]
    return PullRequestList(status, remote.repository, pulls)


@dataclass(frozen=True)
class ForgeSession:
    store: Store
    adapter: ForgeAdapter
    git_repo: GitRepo
    reviewer: Reviewer


def review_pull_request(session: ForgeSession, repo: Repo, number: int, repository: str | None = None) -> Review:
    store, adapter, git_repo = session.store, session.adapter, session.git_repo
    remote = require_remote(adapter, git_repo, repository)
    conversation = adapter.pull_request_conversation(remote.repository, number)
    pull = conversation.pull
    head_ref, base_ref = fetch_pull_request(git_repo, remote, pull)
    review = existing_review(store, repo, remote.repository, pull.number) or store.reviews.find_or_add_review(repo.id, head_ref, base_ref)
    review.head_ref, review.base_ref = head_ref, base_ref
    link = _save_link(store, review, adapter.provider, remote.repository, pull)
    result = refresh_review(store, review, git_repo)
    import_conversation(ReviewContext(store, review, session.reviewer), adapter, link, result.revision, conversation)
    return review


def sync_review(session: ForgeSession, review: Review, link: ForgeLink) -> RefreshResult | None:
    store, adapter, git_repo = session.store, session.adapter, session.git_repo
    remote = require_remote(adapter, git_repo, link.repository)
    conversation = adapter.pull_request_conversation(link.repository, link.pr_number, link.conversation_cursor)
    pull = conversation.pull
    _save_link(store, review, adapter.provider, link.repository, pull)
    if pull.state != OPEN_STATE:
        return None
    review.head_ref, review.base_ref = fetch_pull_request(git_repo, remote, pull)
    result = refresh_review(store, review, git_repo)
    import_conversation(ReviewContext(store, review, session.reviewer), adapter, link, result.revision, conversation)
    return result


def sync_conversation(context: ReviewContext, adapter: ForgeAdapter, link: ForgeLink) -> ConversationSync:
    revision = context.store.reviews.latest_revision(context.review.id)
    if revision is None:
        raise ConflictError("This review has no revision yet")
    conversation = adapter.pull_request_conversation(link.repository, link.pr_number, link.conversation_cursor)
    pull = conversation.pull
    _save_link(context.store, context.review, adapter.provider, link.repository, pull)
    changes = import_conversation(context, adapter, link, revision, conversation)
    return ConversationSync(changes, pull.head_sha != revision.head_sha, pull.state)


def fetch_pull_request(git_repo: GitRepo, remote: GitHubRemote, pull: PullRequest) -> tuple[str, str]:
    if not git_repo.is_valid_branch_name(pull.base_ref):
        raise InvalidRequestError(f"Unexpected base branch name {pull.base_ref!r}")
    head_ref = pull_ref(pull.number)
    base_ref = f"{remote.remote}/{pull.base_ref}"
    base_refspec = f"+refs/heads/{pull.base_ref}:refs/remotes/{base_ref}"
    pull_head = f"refs/pull/{pull.number}/head"
    try:
        git_repo.fetch_refspecs(remote.remote, [f"+{pull_head}:{head_ref}", base_refspec])
    except GitError as error:
        if f"couldn't find remote ref {pull_head}" not in error.stderr:
            raise PullRequestFetchError(error.command, error.stderr) from error
        _fetch_head_branch(git_repo, remote, pull, head_ref, base_refspec)
    return head_ref, base_ref


def _fetch_head_branch(git_repo: GitRepo, remote: GitHubRemote, pull: PullRequest, head_ref: str, base_refspec: str) -> None:
    if pull.is_cross_repository or not git_repo.is_valid_branch_name(pull.head_ref):
        raise MissingPullHeadError(MISSING_HEAD_MESSAGE)
    branch = f"refs/heads/{pull.head_ref}"
    fetched = f"{BRANCH_REF_PREFIX}{pull.number}"
    try:
        git_repo.fetch_refspecs(remote.remote, [f"+{branch}:{fetched}", base_refspec])
    except GitError as error:
        if f"couldn't find remote ref {branch}" in error.stderr:
            raise MissingPullHeadError(MISSING_HEAD_MESSAGE) from error
        raise PullRequestFetchError(error.command, error.stderr) from error
    commit = git_repo.resolve_commit(fetched)
    if commit != pull.head_sha:
        raise MissingPullHeadError(MISSING_HEAD_MESSAGE)
    git_repo.update_ref(head_ref, commit)


def require_remote(adapter: ForgeAdapter, git_repo: GitRepo, repository: str | None = None) -> GitHubRemote:
    remote = github_remote(adapter, git_repo, repository)
    if remote is None:
        raise ConflictError(f"This repository has no GitHub remote for {repository}" if repository else "This repository has no GitHub remote")
    return remote


def same_repository(first: str, second: str) -> bool:
    return first.lower() == second.lower()


def existing_review(store: Store, repo: Repo, repository: str, number: int) -> Review | None:
    links = store.forge.links_for_repo(repo.id)
    link = next((link for link in links if same_repository(link.repository, repository) and link.pr_number == number), None)
    return store.reviews.get_review(link.review_id) if link else None


def _save_link(store: Store, review: Review, provider: str, repository: str, pull: PullRequest) -> ForgeLink:
    link = ForgeLink(
        review_id=review.id,
        provider=provider,
        repository=repository,
        pr_number=pull.number,
        title=pull.title,
        author=pull.author,
        url=pull.url,
        state=pull.state,
        description=pull.body,
        approval=pull.approval,
        synced_at=utcnow(),
    )
    return store.forge.save_link(link)
