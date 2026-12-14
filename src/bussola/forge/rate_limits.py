import math
import re
import secrets
import time
from dataclasses import dataclass
from typing import Protocol

SECONDS_PER_CREATED_ITEM = 1.0
RATE_LIMIT_RETRIES = 2
RATE_LIMIT_BACKOFF_SECONDS = 20.0
MAX_RATE_LIMIT_WAIT_SECONDS = 60.0
JITTER_RATIO = 0.25
JITTER_SOURCE = secrets.SystemRandom()
HEADER_END = re.compile(rb"\r?\n\r?\n")
STATUS_LINE = re.compile(r"^HTTP/\S+ (?P<status>\d{3})")
STDERR_STATUS = re.compile(r"\(HTTP (?P<status>\d{3})\)")
RATE_LIMIT_WORDS = ("rate limit", "abuse")
TOO_MANY_REQUESTS = 429
FORBIDDEN = 403


class Clock(Protocol):
    def monotonic(self) -> float: ...
    def time(self) -> float: ...
    def sleep(self, seconds: float) -> None: ...
    def random(self) -> float: ...


class SystemClock:
    def monotonic(self) -> float:
        return time.monotonic()

    def time(self) -> float:
        return time.time()

    def sleep(self, seconds: float) -> None:
        time.sleep(seconds)

    def random(self) -> float:
        return JITTER_SOURCE.random()


def with_jitter(seconds: float, clock: Clock) -> float:
    return seconds * (1 + JITTER_RATIO * clock.random())


@dataclass(frozen=True)
class Response:
    status: int | None
    headers: dict[str, str]
    body: bytes


def parse_response(output: bytes, stderr: str = "") -> Response:
    stderr_status = STDERR_STATUS.search(stderr)
    fallback = int(stderr_status["status"]) if stderr_status else None
    if not output.startswith(b"HTTP/"):
        return Response(fallback, {}, output)
    separator = HEADER_END.search(output)
    head, body = (output[: separator.start()], output[separator.end() :]) if separator else (output, b"")
    lines = head.decode(errors="replace").splitlines()
    status_line = STATUS_LINE.match(lines[0]) if lines else None
    headers = {name.strip().lower(): value.strip() for name, sep, value in (line.partition(":") for line in lines[1:]) if sep}
    return Response(int(status_line["status"]) if status_line else fallback, headers, body)


def is_rate_limited(response: Response, message: str) -> bool:
    if response.status == TOO_MANY_REQUESTS:
        return True
    if response.status != FORBIDDEN:
        return False
    text = f"{message}\n{response.body.decode(errors='replace')}".lower()
    return response.headers.get("x-ratelimit-remaining") == "0" or any(word in text for word in RATE_LIMIT_WORDS)


def retry_delay(headers: dict[str, str], attempt: int, now: float) -> float:
    retry_after = headers.get("retry-after", "")
    if retry_after.isdigit():
        return float(retry_after)
    reset = headers.get("x-ratelimit-reset", "")
    if headers.get("x-ratelimit-remaining") == "0" and reset.isdigit():
        return max(float(reset) - now, 0.0) + 1.0
    return RATE_LIMIT_BACKOFF_SECONDS * 2**attempt


def rate_limit_message(delay: float) -> str:
    minutes = max(1, math.ceil(delay / 60))
    unit = "minute" if minutes == 1 else "minutes"
    return f"GitHub is limiting how fast comments can be created. Try again in about {minutes} {unit}."
