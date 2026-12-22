from dataclasses import dataclass

from bussola.forge.base import ForgeAdapter, StackedPullRequest
from bussola.forge.pulls import OPEN_STATE, same_repository
from bussola.review.context import ReviewContext
from bussola.storage.models import ForgeLink


@dataclass(frozen=True)
class ReviewStackPull:
    pull: StackedPullRequest
    position: int
    review_id: int | None


@dataclass(frozen=True)
class ReviewStack:
    number: int
    repository: str
    pulls: list[ReviewStackPull]


def review_stack(context: ReviewContext, adapter: ForgeAdapter, link: ForgeLink) -> ReviewStack | None:
    stack = adapter.pull_request_stack(link.repository, link.pr_number)
    if stack is None:
        return None
    reviews = {
        known.pr_number: known.review_id
        for known in context.store.forge.links_for_repo(context.review.repo_id)
        if same_repository(known.repository, link.repository)
    }
    open_pulls = [pull for pull in stack.pulls if pull.state == OPEN_STATE]
    pulls = [ReviewStackPull(pull, position, reviews.get(pull.number)) for position, pull in enumerate(open_pulls, start=1)]
    return ReviewStack(stack.number, link.repository, pulls)
