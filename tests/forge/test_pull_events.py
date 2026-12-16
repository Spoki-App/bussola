import http.client
import json
import threading
import time
from collections.abc import Callable, Generator
from pathlib import Path
from queue import Empty, Queue
from typing import Any

import pytest
import uvicorn

from bussola.app import create_app
from bussola.config import AppSettings
from bussola.forge.base import ForgeError, PullSignal
from bussola.forge.exchange import exchange_lock
from bussola.forge.pull_events import ExchangeBusyError, Follower, Limits, Listening, Missed, Notice, PullEvents, PullKey, Synced
from bussola.forge.pulls import ConversationSync
from bussola.handler.server import ServerAddress
from bussola.handler.serving import PublishedServer
from tests.apiclient import ApiClient
from tests.forge.conftest import GITHUB_URL, SECOND, GitHubSandbox
from tests.gitrepo import GitFixture
from tests.handler.test_server import free_port

WAIT_SECONDS = 10
QUICK = Limits(listeners=2, followers=2, linger_seconds=0.1, settle_seconds=0.05)
RESULT = ConversationSync(changes=1, new_commits=True, state="OPEN")
FIRST_PULL = PullKey("acme/widgets", 7)
SECOND_PULL = PullKey("acme/widgets", 8)
THIRD_PULL = PullKey("acme/widgets", 9)


class FakeListener:
    def __init__(self, number: int, signal: Callable[[PullSignal], None]) -> None:
        self.number = number
        self.signal = signal
        self.stopped = threading.Event()

    def stop(self) -> None:
        self.stopped.set()


class Harness:
    def __init__(self, limits: Limits = QUICK) -> None:
        self.listeners: list[FakeListener] = []
        self.synced: list[int] = []
        self.failures: list[Exception] = []
        self.events = PullEvents(self.listen, self.sync, limits)

    def listen(self, _repository: str, number: int, on_signal: Callable[[PullSignal], None]) -> FakeListener:
        listener = FakeListener(number, on_signal)
        self.listeners.append(listener)
        return listener

    def sync(self, review_id: int) -> ConversationSync:
        self.synced.append(review_id)
        if self.failures:
            raise self.failures.pop(0)
        return RESULT

    def follow(self, pulls: dict[int, PullKey]) -> tuple[Follower, Queue[Notice | None]]:
        notices: Queue[Notice | None] = Queue()
        follower = Follower(pulls, notices.put)
        self.events.follow(follower)
        return follower, notices

    def active(self) -> list[int]:
        return [listener.number for listener in self.listeners if not listener.stopped.is_set()]


@pytest.fixture
def harness() -> Generator[Harness]:
    instance = Harness()
    yield instance
    instance.events.close()


def test_a_burst_of_events_syncs_the_review_once_and_tells_its_followers(harness: Harness) -> None:
    _, notices = harness.follow({1: FIRST_PULL})

    harness.listeners[0].signal(PullSignal.LISTENING)
    for _ in range(3):
        harness.listeners[0].signal(PullSignal.CHANGED)

    assert notices.get(timeout=WAIT_SECONDS) == Listening(1, True)
    assert notices.get(timeout=WAIT_SECONDS) == Synced(1, RESULT)
    with pytest.raises(Empty):
        notices.get(timeout=0.3)
    assert harness.synced == [1]


def test_an_interrupted_listener_is_reported_and_syncs_again_when_it_is_back(harness: Harness) -> None:
    _, notices = harness.follow({1: FIRST_PULL})
    signals = (PullSignal.LISTENING, PullSignal.SILENT, PullSignal.SILENT)
    for signal in signals:
        harness.listeners[0].signal(signal)

    assert [notices.get(timeout=WAIT_SECONDS) for _ in range(3)] == [Listening(1, True), Listening(1, False), Synced(1, RESULT)]

    harness.listeners[0].signal(PullSignal.LISTENING)

    assert [notices.get(timeout=WAIT_SECONDS) for _ in range(2)] == [Listening(1, True), Synced(1, RESULT)]


def test_a_failed_sync_is_reported_and_a_busy_review_is_tried_again(harness: Harness) -> None:
    _, notices = harness.follow({1: FIRST_PULL})
    harness.failures = [ExchangeBusyError(), ForgeError("rate limited")]

    harness.listeners[0].signal(PullSignal.CHANGED)

    assert notices.get(timeout=WAIT_SECONDS) == Missed(1)
    assert harness.synced == [1, 1]


def test_an_unexpected_failure_does_not_stop_later_syncs(harness: Harness) -> None:
    _, notices = harness.follow({1: FIRST_PULL})
    harness.failures = [KeyError("headRefOid")]

    harness.listeners[0].signal(PullSignal.CHANGED)
    assert notices.get(timeout=WAIT_SECONDS) == Missed(1)
    harness.listeners[0].signal(PullSignal.CHANGED)

    assert notices.get(timeout=WAIT_SECONDS) == Synced(1, RESULT)


def test_followers_of_the_same_pull_request_share_a_listener_kept_for_a_moment_after_the_last_one(harness: Harness) -> None:
    first, _ = harness.follow({1: FIRST_PULL})
    harness.listeners[0].signal(PullSignal.LISTENING)
    second, notices = harness.follow({1: FIRST_PULL})

    assert notices.get(timeout=WAIT_SECONDS) == Listening(1, True)
    assert not harness.events.has_room()

    harness.events.unfollow(first)
    harness.events.unfollow(second)
    third, _ = harness.follow({1: FIRST_PULL})
    time.sleep(QUICK.linger_seconds * 2)
    assert harness.active() == [7]

    harness.events.unfollow(third)
    assert harness.listeners[0].stopped.wait(WAIT_SECONDS)
    assert len(harness.listeners) == 1


def test_listeners_are_limited_and_unused_ones_make_room() -> None:
    harness = Harness(Limits(listeners=2, linger_seconds=60))
    first, _ = harness.follow({1: FIRST_PULL, 2: SECOND_PULL, 3: THIRD_PULL})
    assert harness.active() == [7, 8]

    harness.follow({2: SECOND_PULL, 3: THIRD_PULL})
    harness.events.unfollow(first)

    assert harness.active() == [8, 9]
    harness.events.close()


def test_no_listener_starts_for_a_while_where_listening_is_not_available(harness: Harness) -> None:
    follower, _ = harness.follow({1: FIRST_PULL})
    harness.listeners[0].signal(PullSignal.UNSUPPORTED)

    harness.events.unfollow(follower)
    harness.follow({1: FIRST_PULL, 2: SECOND_PULL})

    assert len(harness.listeners) == 1


def test_closing_stops_the_listeners_and_ends_the_streams(harness: Harness) -> None:
    _, notices = harness.follow({1: FIRST_PULL})

    harness.events.close()

    assert notices.get(timeout=WAIT_SECONDS) is None
    assert harness.active() == []
    assert not harness.events.has_room()
    _, late = harness.follow({1: FIRST_PULL})
    assert late.get(timeout=WAIT_SECONDS) is None
    assert len(harness.listeners) == 1


class RunningServer:
    def __init__(self, git: GitFixture, data_dir: Path) -> None:
        self.address = ServerAddress("127.0.0.1", free_port(), "")
        self.app = create_app(AppSettings(data_dir=data_dir, static_dir=data_dir / "static", identity_dir=git.root))
        config = uvicorn.Config(self.app, host=self.address.host, port=self.address.port, log_level="warning")
        self.server = PublishedServer(config, data_dir, self.address, end_streams=self.app.state.bussola.pull_events.close)
        self.thread = threading.Thread(target=self.server.run)
        self.thread.start()
        wait_until(lambda: self.server.started)

    def stream(self, *review_ids: int) -> tuple[http.client.HTTPConnection, http.client.HTTPResponse]:
        connection = http.client.HTTPConnection(self.address.host, self.address.port, timeout=WAIT_SECONDS)
        connection.request("GET", "/api/pulls/events?" + "&".join(f"review={review_id}" for review_id in review_ids))
        return connection, connection.getresponse()

    def stop(self) -> bool:
        self.server.should_exit = True
        self.thread.join(WAIT_SECONDS)
        return not self.thread.is_alive()


def wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + WAIT_SECONDS
    while not condition():
        assert time.monotonic() < deadline
        time.sleep(0.02)


def next_notice(response: http.client.HTTPResponse) -> dict[str, Any]:
    while line := response.readline().decode():
        if line.startswith("data: "):
            return json.loads(line.removeprefix("data: "))
    raise AssertionError("The stream ended")


@pytest.fixture
def pull_review(github: GitHubSandbox, api: ApiClient) -> int:
    github.open_pull_request({"app.py": SECOND})
    repo = api.call("POST", "/repos", 201, {"path": str(github.local.root)})
    return api.call("POST", f"/repos/{repo['id']}/pulls/7/review", 201)["id"]


@pytest.fixture
def server(pull_review: int, git_repo: GitFixture, data_dir: Path) -> Generator[RunningServer]:
    assert pull_review
    running = RunningServer(git_repo, data_dir)
    yield running
    assert running.stop()


def test_a_comment_on_github_reaches_the_page_as_it_is_announced(server: RunningServer, pull_review: int, github: GitHubSandbox, api: ApiClient) -> None:
    connection, response = server.stream(pull_review)

    assert response.getheader("content-type", "").startswith("text/event-stream")
    assert next_notice(response) == {"type": "listening", "review_id": pull_review, "listening": True}
    assert next_notice(response) == {"type": "synced", "review_id": pull_review, "result": {"changes": 0, "new_commits": False, "state": "OPEN"}}

    note = {"databaseId": 50, "author": {"login": "carol"}, "body": "Looks right", "createdAt": "2026-12-01T10:00:00Z", "url": f"{GITHUB_URL}#1"}
    github.fake_gh.configure(conversation={"comments": [note]})
    github.fake_gh.announce("com.github.pull_request.review.submitted.v1")

    assert next_notice(response)["result"]["changes"] == 1
    assert [thread["comments"][0]["body"] for thread in api.call("GET", f"/reviews/{pull_review}/threads")] == ["Looks right"]
    connection.close()


def test_leaving_the_page_frees_its_place(server: RunningServer, pull_review: int) -> None:
    events = server.app.state.bussola.pull_events
    streams = [server.stream(pull_review) for _ in range(Limits().followers)]
    for _, response in streams:
        next_notice(response)

    assert server.stream(pull_review)[1].status == 204

    for connection, response in streams:
        response.close()
        connection.close()
    wait_until(events.has_room)


def test_a_review_without_a_pull_request_has_nothing_to_listen_to(server: RunningServer) -> None:
    assert server.stream(999)[1].status == 204


def test_the_server_stops_while_a_page_is_listening(server: RunningServer, pull_review: int) -> None:
    connection, response = server.stream(pull_review)
    next_notice(response)

    assert server.stop()

    response.read()
    assert response.isclosed()
    connection.close()


def test_an_announcement_waits_for_the_comments_being_sent(server: RunningServer, pull_review: int, github: GitHubSandbox) -> None:
    connection, response = server.stream(pull_review)
    assert [next_notice(response)["type"] for _ in range(2)] == ["listening", "synced"]
    github.fake_gh.clear_log()

    with exchange_lock(pull_review):
        github.fake_gh.announce("com.github.pull_request.review.submitted.v1")
        time.sleep(Limits().settle_seconds + 0.5)
        assert github.fake_gh.calls() == []

    assert next_notice(response)["type"] == "synced"
    connection.close()
