import asyncio
import json
from collections.abc import AsyncGenerator, Callable
from dataclasses import asdict
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.responses import StreamingResponse

from bussola.api.state import app_state
from bussola.errors import NotFoundError
from bussola.forge.base import ForgeAdapter
from bussola.forge.exchange import exchange_lock
from bussola.forge.publish import require_link
from bussola.forge.pull_events import ExchangeBusyError, Follower, Listening, Missed, Notice, PullEvents, PullKey
from bussola.forge.pulls import ConversationSync, sync_conversation
from bussola.identity import GitConfigIdentity
from bussola.review.context import ReviewContext
from bussola.storage.database import Database
from bussola.storage.repositories import Store

KEEP_ALIVE_SECONDS = 20.0
KEEP_ALIVE = ": keep-alive\n\n"
MAX_REVIEWS = 100

router = APIRouter(tags=["forge"])


def followed_pulls(request: Request, review: Annotated[list[int], Query(min_length=1, max_length=MAX_REVIEWS)]) -> dict[int, PullKey]:
    with app_state(request).database.session() as session:
        store = Store(session)
        links = ((review_id, store.forge.link(review_id)) for review_id in dict.fromkeys(review))
        return {review_id: PullKey(link.repository, link.pr_number) for review_id, link in links if link is not None}


@router.get("/pulls/events")
async def pull_events(pulls: Annotated[dict[int, PullKey], Depends(followed_pulls)], request: Request) -> Response:
    events = app_state(request).pull_events
    if not pulls or not events.has_room():
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    return StreamingResponse(_stream(events, pulls), media_type="text/event-stream", headers={"Cache-Control": "no-store"})


async def _stream(events: PullEvents, pulls: dict[int, PullKey]) -> AsyncGenerator[str]:
    loop = asyncio.get_running_loop()
    notices: asyncio.Queue[Notice | None] = asyncio.Queue()

    def notify(notice: Notice | None) -> None:
        loop.call_soon_threadsafe(notices.put_nowait, notice)

    follower = Follower(pulls, notify)
    events.follow(follower)
    try:
        yield KEEP_ALIVE
        while True:
            try:
                notice = await asyncio.wait_for(notices.get(), KEEP_ALIVE_SECONDS)
            except TimeoutError:
                yield KEEP_ALIVE
                continue
            if notice is None:
                return
            yield f"data: {json.dumps(_payload(notice))}\n\n"
    finally:
        events.unfollow(follower)


def _payload(notice: Notice) -> dict[str, object]:
    if isinstance(notice, Listening):
        return {"type": "listening", **asdict(notice)}
    if isinstance(notice, Missed):
        return {"type": "missed", **asdict(notice)}
    return {"type": "synced", "review_id": notice.review_id, "result": asdict(notice.result)}


def event_sync(database: Database, identity: GitConfigIdentity, forge: ForgeAdapter) -> Callable[[int], ConversationSync]:
    def sync(review_id: int) -> ConversationSync:
        lock = exchange_lock(review_id)
        if not lock.acquire(blocking=False):
            raise ExchangeBusyError
        try:
            with database.session() as session:
                store = Store(session)
                review = store.reviews.get_review(review_id)
                if review is None:
                    raise NotFoundError(f"Review {review_id} not found")
                author = identity.current()
                context = ReviewContext(store, review, store.reviews.reviewer(author.email, author.name))
                result = sync_conversation(context, forge, require_link(context))
                store.commit()
                return result
        finally:
            lock.release()

    return sync
