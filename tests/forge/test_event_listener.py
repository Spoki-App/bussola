import sys
from pathlib import Path
from queue import Empty, Queue

import pytest

from bussola.forge.base import PullSignal
from bussola.forge.event_listener import EventListener
from bussola.forge.github import PULL_EVENTS, GitHubAdapter
from tests.forge.conftest import FakeGh

WAIT_SECONDS = 10


def script(*lines: str) -> list[str]:
    return [sys.executable, "-c", "\n".join(["import sys, time", *lines])]


def say(text: str) -> str:
    return f"print({text!r}, flush=True)"


def test_reads_the_announcements_of_gh_as_signals() -> None:
    signals: Queue[PullSignal] = Queue()
    command = script(
        say("Listening for events."),
        say("Changes made before this point are not reported; read the current state now."),
        say('{"type": "com.github.pull_request.head.changed.v1", "note": "retrying"}'),
        say("Event stream closed, reconnecting."),
        say("Listening for events."),
        "time.sleep(60)",
    )

    listener = EventListener(command, {}, signals.put)
    heard = [signals.get(timeout=WAIT_SECONDS) for _ in range(4)]
    listener.stop()

    assert heard == [PullSignal.LISTENING, PullSignal.CHANGED, PullSignal.SILENT, PullSignal.LISTENING]
    assert listener.join(WAIT_SECONDS)
    assert signals.empty()


def test_listens_again_at_once_after_its_own_time_limit() -> None:
    signals: Queue[PullSignal] = Queue()

    listener = EventListener(script(say("Listening for events."), "sys.exit(8)"), {}, signals.put)
    heard = [signals.get(timeout=WAIT_SECONDS) for _ in range(3)]
    listener.stop()

    assert heard == [PullSignal.LISTENING, PullSignal.SILENT, PullSignal.LISTENING]
    assert listener.join(WAIT_SECONDS)


def test_waits_before_listening_again_after_a_failure() -> None:
    signals: Queue[PullSignal] = Queue()

    listener = EventListener(script(say("HTTP 422: Subscription limit exceeded"), "sys.exit(1)"), {}, signals.put)

    assert signals.get(timeout=WAIT_SECONDS) == PullSignal.SILENT
    with pytest.raises(Empty):
        signals.get(timeout=0.5)
    listener.stop()
    assert listener.join(WAIT_SECONDS)


@pytest.mark.parametrize("message", ["event subscriptions are in preview and not enabled for this account", 'unknown command "event" for "gh"'])
def test_gives_up_where_listening_is_not_available(message: str) -> None:
    signals: Queue[PullSignal] = Queue()

    listener = EventListener(script(say(message), "sys.exit(1)"), {}, signals.put)

    assert [signals.get(timeout=WAIT_SECONDS) for _ in range(2)] == [PullSignal.SILENT, PullSignal.UNSUPPORTED]
    assert listener.join(WAIT_SECONDS)


def test_gives_up_without_gh(tmp_path: Path) -> None:
    signals: Queue[PullSignal] = Queue()

    listener = EventListener([str(tmp_path / "gh")], {}, signals.put)

    assert signals.get(timeout=WAIT_SECONDS) == PullSignal.UNSUPPORTED
    assert listener.join(WAIT_SECONDS)


def test_the_adapter_listens_to_the_events_of_one_pull_request(fake_gh: FakeGh) -> None:
    signals: Queue[PullSignal] = Queue()

    listener = GitHubAdapter().listen("acme/widgets", 7, signals.put)
    started = signals.get(timeout=WAIT_SECONDS)
    fake_gh.announce(PULL_EVENTS[0])
    announced = signals.get(timeout=WAIT_SECONDS)
    listener.stop()

    assert (started, announced) == (PullSignal.LISTENING, PullSignal.CHANGED)
    assert listener.join(WAIT_SECONDS)
    args = fake_gh.calls()[0]["args"]
    assert args[:4] == ["event", "listen", "--resource", "https://github.com/acme/widgets/pull/7"]
    assert args[args.index("--event") + 1] == ",".join(PULL_EVENTS)
    assert "--follow" in args
