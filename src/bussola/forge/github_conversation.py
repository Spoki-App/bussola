import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from itertools import takewhile
from typing import Any

from bussola.forge.base import DiffSide, NoteSource, RemoteNote, RemoteThread

type JsonObject = dict[str, Any]
type GraphQL = Callable[..., Any]
type RestList = Callable[[str], list[JsonObject]]

ISSUE_COMMENT_PREFIX = "issue-"
REVIEW_PREFIX = "review-"
PENDING_STATE = "PENDING"
CURSOR_VERSION = 1
THREAD_BATCH_SIZE = 50
FULL_SYNC_INTERVAL = timedelta(hours=1)
EDIT_LOOKBACK = timedelta(minutes=5)
SINCE_FORMAT = "%Y-%m-%dT%H:%M:%SZ"
PAGINATE = ("--paginate", "--slurp")

PAGE_INFO = "pageInfo { hasNextPage endCursor }"
NOTE_FIELDS = "databaseId author { login } body createdAt url"
NOTES = f"totalCount {PAGE_INFO} edges {{ cursor node {{ {NOTE_FIELDS} }} }}"
REVIEWS = f"totalCount {PAGE_INFO} edges {{ cursor node {{ databaseId state author {{ login }} body submittedAt url }} }}"
THREAD_FIELDS = "id isResolved isOutdated path line startLine diffSide"
FULL_THREADS = f"{PAGE_INFO} nodes {{ {THREAD_FIELDS} comments(first: 100) {{ {NOTES} }} }}"
THREAD_SUMMARIES = f"{PAGE_INFO} nodes {{ {THREAD_FIELDS} comments(first: 1) {{ totalCount nodes {{ databaseId }} }} }}"
APPROVAL_FIELDS = "reviewDecision latestOpinionatedReviews(first: 100, writersOnly: true) { nodes { state } }"
PULL_FIELDS = f"number title url state isDraft body headRefOid headRefName baseRefName isCrossRepository author {{ login }} {APPROVAL_FIELDS}"


def _conversation_query(threads: str) -> str:
    return f"""
query Conversation($owner: String!, $name: String!, $number: Int!, $comments: String, $reviews: String) {{
  viewer {{ login }}
  repository(owner: $owner, name: $name) {{
    pullRequest(number: $number) {{
      {PULL_FIELDS}
      comments(first: 100, after: $comments) {{ {NOTES} }}
      reviews(first: 100, after: $reviews) {{ {REVIEWS} }}
      reviewThreads(first: 100) {{ {threads} }}
    }}
  }}
}}
"""


def _pages_query(operation: str, selection: str) -> str:
    return f"""
query {operation}($owner: String!, $name: String!, $number: Int!, $endCursor: String) {{
  repository(owner: $owner, name: $name) {{ pullRequest(number: $number) {{ {selection} }} }}
}}
"""


FULL_CONVERSATION_QUERY = _conversation_query(FULL_THREADS)
CONVERSATION_UPDATES_QUERY = _conversation_query(THREAD_SUMMARIES)
COMMENT_PAGES_QUERY = _pages_query("ConversationComments", f"comments(first: 100, after: $endCursor) {{ {NOTES} }}")
REVIEW_PAGES_QUERY = _pages_query("ConversationReviews", f"reviews(first: 100, after: $endCursor) {{ {REVIEWS} }}")
FULL_THREAD_PAGES_QUERY = _pages_query("ConversationThreads", f"reviewThreads(first: 100, after: $endCursor) {{ {FULL_THREADS} }}")
THREAD_SUMMARY_PAGES_QUERY = _pages_query("ConversationThreadSummaries", f"reviewThreads(first: 100, after: $endCursor) {{ {THREAD_SUMMARIES} }}")
THREAD_COMMENTS_QUERY = f"""
query ThreadComments($thread: ID!, $endCursor: String) {{
  node(id: $thread) {{ ... on PullRequestReviewThread {{ comments(first: 100, after: $endCursor) {{ {NOTES} }} }} }}
}}
"""


@dataclass(frozen=True)
class Position:
    cursor: str | None = None
    seen: int = 0


@dataclass(frozen=True)
class Watermark:
    comments: Position
    reviews: Position
    threads: dict[str, Position]
    read_at: datetime
    full_at: datetime

    def dump(self) -> str:
        return json.dumps(
            {
                "version": CURSOR_VERSION,
                "comments": _dump_position(self.comments),
                "reviews": _dump_position(self.reviews),
                "threads": {thread_id: _dump_position(position) for thread_id, position in self.threads.items()},
                "read_at": self.read_at.isoformat(),
                "full_at": self.full_at.isoformat(),
            }
        )

    @classmethod
    def load(cls, text: str | None) -> "Watermark | None":
        if not text:
            return None
        try:
            data = json.loads(text)
            if data["version"] != CURSOR_VERSION:
                return None
            threads = {str(thread_id): _load_position(value) for thread_id, value in data["threads"].items()}
            read_at, full_at = datetime.fromisoformat(data["read_at"]), datetime.fromisoformat(data["full_at"])
            if read_at.tzinfo is None or full_at.tzinfo is None:
                return None
            return cls(_load_position(data["comments"]), _load_position(data["reviews"]), threads, read_at, full_at)
        except (ValueError, KeyError, TypeError, AttributeError):
            return None


@dataclass(frozen=True)
class PullAddress:
    owner: str
    name: str
    number: int

    def variables(self) -> dict[str, str | int]:
        return {"owner": self.owner, "name": self.name, "number": self.number}


@dataclass(frozen=True)
class ConversationRead:
    viewer: str
    pull: JsonObject
    notes: list[RemoteNote]
    threads: list[RemoteThread]
    partial: frozenset[NoteSource]
    edits: list[RemoteNote]
    cursor: str


@dataclass(frozen=True)
class Listing:
    nodes: list[JsonObject]
    position: Position
    complete: bool


@dataclass(frozen=True)
class ThreadComments:
    nodes: list[JsonObject]
    position: Position
    total: int

    @property
    def consistent(self) -> bool:
        return self.position.seen == self.total


@dataclass(frozen=True)
class ThreadListing:
    threads: list[JsonObject]
    comments: dict[str, ThreadComments]
    complete: bool


@dataclass(frozen=True)
class ConversationReader:
    graphql: GraphQL
    rest: RestList
    address: PullAddress
    now: datetime

    def read(self, cursor: str | None) -> ConversationRead:
        known = Watermark.load(cursor)
        if known is not None and self.now - known.full_at >= FULL_SYNC_INTERVAL:
            known = None
        response = self.graphql(CONVERSATION_UPDATES_QUERY if known else FULL_CONVERSATION_QUERY, **self._first_page_variables(known))
        data: JsonObject = response["data"]
        pull: JsonObject = data["repository"]["pullRequest"]
        comments = self._listing(pull["comments"], COMMENT_PAGES_QUERY, "comments", known.comments if known else None, _never_pending)
        reviews = self._listing(pull["reviews"], REVIEW_PAGES_QUERY, "reviews", known.reviews if known else None, _pending_review)
        threads = self._threads(pull["reviewThreads"], known)
        missing = {NoteSource.COMMENTS: not comments.complete, NoteSource.REVIEWS: not reviews.complete, NoteSource.THREADS: not threads.complete}
        watermark = Watermark(
            comments.position,
            reviews.position,
            {thread_id: listed.position for thread_id, listed in threads.comments.items()},
            self.now,
            known.full_at if known else self.now,
        )
        notes = [_note(item, ISSUE_COMMENT_PREFIX, "createdAt") for item in comments.nodes]
        notes += [_note(item, REVIEW_PREFIX, "submittedAt") for item in reviews.nodes if str(item.get("body") or "").strip()]
        viewer: JsonObject = data.get("viewer") or {}
        return ConversationRead(
            viewer=str(viewer.get("login", "")),
            pull={**pull, "reviewThreads": {"nodes": threads.threads}},
            notes=notes,
            threads=[_remote_thread(summary, threads.comments[str(summary["id"])].nodes) for summary in threads.threads],
            partial=frozenset(source for source, partial in missing.items() if partial),
            edits=self._edits(known.read_at) if known else [],
            cursor=watermark.dump(),
        )

    def _first_page_variables(self, known: Watermark | None) -> dict[str, str | int]:
        variables = self.address.variables()
        if known is not None and known.comments.cursor:
            variables["comments"] = known.comments.cursor
        if known is not None and known.reviews.cursor:
            variables["reviews"] = known.reviews.cursor
        return variables

    def _listing(self, first: JsonObject, query: str, key: str, known: Position | None, pending: Callable[[JsonObject], bool]) -> Listing:
        pages = self._following(first, query, key)
        edges = _edges(pages)
        if known is not None and known.seen + len(edges) == _total(pages[-1]):
            return Listing([edge["node"] for edge in edges], _advance(known, edges, pending), complete=False)
        if known is not None:
            edges = _edges(self._pages(query, key, None))
        return Listing([edge["node"] for edge in edges], _advance(Position(), edges, pending), complete=True)

    def _threads(self, first: JsonObject, known: Watermark | None) -> ThreadListing:
        if known is None:
            nodes = [node for page in self._following(first, FULL_THREAD_PAGES_QUERY, "reviewThreads") for node in _nodes(page)]
            comments = {str(node["id"]): self._whole_thread(str(node["id"]), node["comments"], Position()) for node in nodes}
            return ThreadListing(nodes, comments, complete=True)
        summaries = [node for page in self._following(first, THREAD_SUMMARY_PAGES_QUERY, "reviewThreads") for node in _nodes(page)]
        comments = self._thread_updates(summaries, known.threads)
        complete = comments is None
        if comments is None:
            comments = self._thread_comments([(str(summary["id"]), Position()) for summary in summaries])
        return ThreadListing([summary for summary in summaries if str(summary["id"]) in comments], comments, complete)

    def _thread_updates(self, summaries: list[JsonObject], known: dict[str, Position]) -> dict[str, ThreadComments] | None:
        totals = {str(summary["id"]): _total(summary.get("comments")) for summary in summaries}
        if any(thread_id not in totals or totals[thread_id] < position.seen for thread_id, position in known.items()):
            return None
        changed = [(thread_id, known.get(thread_id, Position())) for thread_id, total in totals.items() if total != known.get(thread_id, Position()).seen]
        fetched = self._thread_comments(changed)
        if not all(listed.consistent for listed in fetched.values()):
            return None
        unchanged = {thread_id: ThreadComments([], known[thread_id], known[thread_id].seen) for thread_id in totals if thread_id in known}
        return {**unchanged, **fetched}

    def _thread_comments(self, threads: Sequence[tuple[str, Position]]) -> dict[str, ThreadComments]:
        fetched: dict[str, ThreadComments] = {}
        for start in range(0, len(threads), THREAD_BATCH_SIZE):
            batch = threads[start : start + THREAD_BATCH_SIZE]
            query, variables = _thread_batch_query(batch)
            data: JsonObject = self.graphql(query, **variables)["data"]
            for index, (thread_id, known) in enumerate(batch):
                node: JsonObject | None = data.get(f"t{index}")
                if node is not None:
                    fetched[thread_id] = self._whole_thread(thread_id, node["comments"], known)
        return fetched

    def _whole_thread(self, thread_id: str, first: JsonObject, known: Position) -> ThreadComments:
        pages = [first]
        info: JsonObject = first.get("pageInfo") or {}
        if info.get("hasNextPage"):
            responses = self.graphql(THREAD_COMMENTS_QUERY, *PAGINATE, thread=thread_id, endCursor=str(info["endCursor"]))
            pages += [response["data"]["node"]["comments"] for response in responses]
        edges = _edges(pages)
        return ThreadComments([edge["node"] for edge in edges], _advance(known, edges, _never_pending), _total(pages[-1]))

    def _following(self, first: JsonObject, query: str, key: str) -> list[JsonObject]:
        info: JsonObject = first.get("pageInfo") or {}
        if not info.get("hasNextPage"):
            return [first]
        return [first, *self._pages(query, key, str(info["endCursor"]))]

    def _pages(self, query: str, key: str, after: str | None) -> list[JsonObject]:
        variables = self.address.variables()
        if after:
            variables["endCursor"] = after
        responses = self.graphql(query, *PAGINATE, **variables)
        return [response["data"]["repository"]["pullRequest"][key] for response in responses]

    def _edits(self, since: datetime) -> list[RemoteNote]:
        query = f"since={(since - EDIT_LOOKBACK).strftime(SINCE_FORMAT)}&per_page=100"
        base = f"repos/{self.address.owner}/{self.address.name}"
        issue = self.rest(f"{base}/issues/{self.address.number}/comments?{query}")
        review = self.rest(f"{base}/pulls/{self.address.number}/comments?{query}")
        return [_rest_note(item, ISSUE_COMMENT_PREFIX) for item in issue] + [_rest_note(item, "") for item in review]


def _nodes(connection: JsonObject | None) -> list[JsonObject]:
    return list((connection or {}).get("nodes") or [])


def _login(author: JsonObject | None) -> str:
    return str(author.get("login", "")) if author else ""


def _edges(pages: list[JsonObject]) -> list[JsonObject]:
    edges: list[JsonObject] = []
    for page in pages:
        edges += page.get("edges") or []
    return edges


def _total(connection: JsonObject | None) -> int:
    return int(connection.get("totalCount", 0)) if connection else 0


def _advance(start: Position, edges: list[JsonObject], pending: Callable[[JsonObject], bool]) -> Position:
    settled = list(takewhile(lambda edge: not pending(edge["node"]), edges))
    return Position(str(settled[-1]["cursor"]), start.seen + len(settled)) if settled else start


def _never_pending(_node: JsonObject) -> bool:
    return False


def _pending_review(node: JsonObject) -> bool:
    return node.get("state") == PENDING_STATE


def _thread_batch_query(threads: Sequence[tuple[str, Position]]) -> tuple[str, dict[str, str | int]]:
    declarations: list[str] = []
    fields: list[str] = []
    variables: dict[str, str | int] = {}
    for index, (thread_id, known) in enumerate(threads):
        declarations.append(f"$t{index}: ID!")
        variables[f"t{index}"] = thread_id
        after = ""
        if known.cursor:
            declarations.append(f"$a{index}: String!")
            variables[f"a{index}"] = known.cursor
            after = f", after: $a{index}"
        fields.append(f"t{index}: node(id: $t{index}) {{ ... on PullRequestReviewThread {{ comments(first: 100{after}) {{ {NOTES} }} }} }}")
    body = "\n  ".join(fields)
    return f"query ThreadBatch({', '.join(declarations)}) {{\n  {body}\n}}", variables


def _dump_position(position: Position) -> list[str | int | None]:
    return [position.cursor, position.seen]


def _load_position(value: list[Any]) -> Position:
    cursor, seen = value
    return Position(str(cursor) if cursor is not None else None, int(seen))


def _note(item: JsonObject, prefix: str, time_field: str) -> RemoteNote:
    return RemoteNote(
        remote_id=f"{prefix}{item['databaseId']}",
        author=_login(item.get("author")),
        body=str(item.get("body") or ""),
        created_at=str(item.get(time_field) or ""),
        url=str(item.get("url") or ""),
    )


def _rest_note(item: JsonObject, prefix: str) -> RemoteNote:
    return RemoteNote(
        remote_id=f"{prefix}{item['id']}",
        author=_login(item.get("user")),
        body=str(item.get("body") or ""),
        created_at=str(item.get("created_at") or ""),
        url=str(item.get("html_url") or ""),
    )


def _remote_thread(summary: JsonObject, comments: list[JsonObject]) -> RemoteThread:
    line = summary.get("line")
    start = summary.get("startLine")
    first = _nodes(summary.get("comments"))
    root = first[0] if first else (comments[0] if comments else {})
    return RemoteThread(
        path=str(summary.get("path") or ""),
        line=int(line) if line is not None else None,
        start_line=int(start) if start is not None else None,
        side=DiffSide.LEFT if summary.get("diffSide") == DiffSide.LEFT else DiffSide.RIGHT,
        resolved=bool(summary.get("isResolved", False)),
        comments=[_note(comment, "", "createdAt") for comment in comments],
        remote_id=str(summary.get("id") or ""),
        root_id=str(root["databaseId"]) if root else "",
        outdated=bool(summary.get("isOutdated", False)),
    )
