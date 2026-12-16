import contextlib
import logging
import socket
from collections.abc import Callable
from pathlib import Path
from typing import Any

import uvicorn

from bussola.handler.server import ServerAddress, publish_server, withdraw_server
from bussola.self_update import RESTART_GRACE_SECONDS, Restarter

logger = logging.getLogger(__name__)


class PublishedServer(uvicorn.Server):
    def __init__(
        self,
        config: uvicorn.Config,
        data_dir: Path,
        address: ServerAddress,
        restarter: Restarter | None = None,
        end_streams: Callable[[], None] | None = None,
    ) -> None:
        super().__init__(config)
        self.data_dir = data_dir
        self.address = address
        self.restarter = restarter
        self.end_streams = end_streams

    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        await super().startup(sockets)
        if self.should_exit:
            return
        try:
            publish_server(self.data_dir, self.address)
        except OSError as error:
            logger.warning("bussola:// links will not find this server: %s", error)
        if self.restarter is not None:
            self.restarter.bind(self.exit_for_restart)

    def exit_for_restart(self) -> None:
        self.config.timeout_graceful_shutdown = int(RESTART_GRACE_SECONDS)
        self.should_exit = True

    async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
        with contextlib.suppress(OSError):
            withdraw_server(self.data_dir, self.address)
        if self.end_streams is not None:
            self.end_streams()
        await super().shutdown(sockets)


def run_published(app: Any, data_dir: Path, address: ServerAddress, restarter: Restarter | None = None) -> None:
    config = uvicorn.Config(app, host=address.host, port=address.port, log_level="warning")
    with contextlib.suppress(KeyboardInterrupt):
        PublishedServer(config, data_dir, address.reachable(), restarter, app.state.bussola.pull_events.close).run()
