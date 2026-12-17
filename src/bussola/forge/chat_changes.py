from collections.abc import Callable
from typing import Any

from bussola.errors import ConflictError, DomainError, NotFoundError
from bussola.forge.base import ForgeAdapter, ForgeError
from bussola.forge.conversation import ResolutionPush
from bussola.review.ai_chat import ChatReply, CommentEdit, ThreadStatusChange
from bussola.review.comment_tools import CodeThread
from bussola.review.context import ReviewContext
from bussola.review.thread_types import ThreadStatus
from bussola.review.threads import edit_comment
from bussola.storage.models import Thread

RESOLVED = "resolved"
REOPENED = "reopened"
EDITED = "edited"
UNKNOWN_PLACE = "Unknown comment"


def apply_chat_changes(context: ReviewContext, adapter: ForgeAdapter, reply: ChatReply) -> list[dict[str, Any]]:
    changes = _ChatChanges(context, adapter, reply.threads)
    done = [changes.set_status(change) for change in reply.thread_changes] + [changes.edit(edit) for edit in reply.comment_edits]
    return [change for change in done if change is not None]


class _ChatChanges:
    def __init__(self, context: ReviewContext, adapter: ForgeAdapter, seen: tuple[CodeThread, ...]) -> None:
        self._context = context
        self._push = ResolutionPush(context, adapter)
        self._threads = {thread.id: thread for thread in seen}
        self._editable = {comment.id: (thread, comment.body) for thread in seen for comment in thread.comments if comment.id is not None}

    def set_status(self, change: ThreadStatusChange) -> dict[str, Any] | None:
        name = RESOLVED if change.status == ThreadStatus.RESOLVED else REOPENED
        seen = self._threads.get(change.thread)
        if seen is None:
            return _record(None, name, "The AI named a thread that does not exist")
        thread = self._context.store.threads.get_thread(change.thread, fresh=True)
        if thread is None:
            return _record(seen, name, "The thread was deleted")
        if thread.status == change.status:
            return None
        return self._apply(seen, name, lambda: self._set_status(thread, change.status))

    def edit(self, edit: CommentEdit) -> dict[str, Any] | None:
        seen, body = self._editable.get(edit.comment, (None, ""))
        if seen is None:
            return _record(None, EDITED, "The AI can only edit your own comments that it read in full")
        return self._apply(seen, EDITED, lambda: self._edit(edit, body))

    def _set_status(self, thread: Thread, status: str) -> None:
        self._push(thread, status == ThreadStatus.RESOLVED)
        thread.status = status

    def _edit(self, edit: CommentEdit, body: str) -> None:
        comment = self._context.store.threads.get_comment(edit.comment, fresh=True)
        if comment is None or comment.deleted_at is not None:
            raise NotFoundError("The comment was deleted")
        if comment.body != body:
            raise ConflictError("The comment changed while the AI was answering")
        edit_comment(self._context, comment, edit.body)

    def _apply(self, seen: CodeThread, name: str, change: Callable[[], None]) -> dict[str, Any]:
        try:
            change()
        except (DomainError, ForgeError) as error:
            return _record(seen, name, str(error))
        self._context.store.commit()
        return _record(seen, name)


def _record(seen: CodeThread | None, change: str, error: str | None = None) -> dict[str, Any]:
    return {"thread_id": seen.id if seen else None, "place": seen.place if seen else UNKNOWN_PLACE, "change": change, "error": error}
