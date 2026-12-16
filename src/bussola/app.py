import webbrowser
from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from bussola.ai.base import AiCancelledError, AiError, AiNotConfiguredError, AiProvider, AiTargetChangedError, AiTimeoutError
from bussola.ai.config import AiSettings
from bussola.ai.providers import build_provider
from bussola.api import API_PREFIX, build_api_router
from bussola.api.pull_events import event_sync
from bussola.api.state import AppState, attach_state
from bussola.config import AppSettings
from bussola.errors import ConflictError, DomainError, ForbiddenError, InvalidRequestError, NotFoundError
from bussola.forge.base import ForgeAdapter, ForgeError
from bussola.forge.github import GitHubAdapter
from bussola.forge.pull_events import PullEvents
from bussola.git import GitError, InvalidRefError
from bussola.identity import GitConfigIdentity
from bussola.navigation.navigator import Navigator
from bussola.review.refs import NoBaseBranchError
from bussola.security import install_security
from bussola.self_update import Updates
from bussola.storage.database import Database
from bussola.updates import UpdateCheckError

INDEX_FILE = "index.html"
REVALIDATE = {"Cache-Control": "no-cache"}
ASSETS_DIR = "assets"
ERROR_STATUS: dict[type[Exception], int] = {
    NotFoundError: status.HTTP_404_NOT_FOUND,
    ConflictError: status.HTTP_409_CONFLICT,
    ForbiddenError: status.HTTP_403_FORBIDDEN,
    InvalidRequestError: status.HTTP_400_BAD_REQUEST,
    InvalidRefError: status.HTTP_400_BAD_REQUEST,
    NoBaseBranchError: status.HTTP_400_BAD_REQUEST,
    GitError: status.HTTP_400_BAD_REQUEST,
    ForgeError: status.HTTP_502_BAD_GATEWAY,
    UpdateCheckError: status.HTTP_502_BAD_GATEWAY,
    AiNotConfiguredError: status.HTTP_400_BAD_REQUEST,
    AiTimeoutError: status.HTTP_504_GATEWAY_TIMEOUT,
    AiCancelledError: status.HTTP_409_CONFLICT,
    AiTargetChangedError: status.HTTP_409_CONFLICT,
    AiError: status.HTTP_502_BAD_GATEWAY,
}


def create_app(
    settings: AppSettings,
    forge: ForgeAdapter | None = None,
    url_opener: Callable[[str], object] | None = None,
    ai_factory: Callable[[AiSettings], AiProvider] | None = None,
    updates: Updates | None = None,
) -> FastAPI:
    navigator = Navigator(settings.data_dir)
    update_services = updates or Updates.for_settings(settings)
    database = Database.open(settings.data_dir)
    identity = GitConfigIdentity(settings.identity_dir)
    adapter = forge or GitHubAdapter()
    events = PullEvents(adapter.listen, event_sync(database, identity, adapter))

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
        update_services.checker.start()
        yield
        events.close()
        update_services.checker.stop()
        navigator.close()

    app = FastAPI(title="bussola", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    state = AppState(
        settings,
        database,
        identity,
        adapter,
        url_opener or webbrowser.open_new_tab,
        navigator,
        ai_factory or build_provider,
        update_services,
        events,
    )
    attach_state(app, state)
    for error_type in ERROR_STATUS:
        app.add_exception_handler(error_type, _handle_error)
    install_security(app, settings)
    app.include_router(build_api_router())
    _mount_frontend(app, settings.static_dir)
    return app


async def _handle_error(_request: Request, error: Exception) -> JSONResponse:
    code = next((code for error_type, code in ERROR_STATUS.items() if isinstance(error, error_type)), status.HTTP_500_INTERNAL_SERVER_ERROR)
    error_code = error.code if isinstance(error, DomainError) else None
    return JSONResponse({"detail": str(error)} | ({"code": error_code} if error_code else {}), status_code=code)


def _mount_frontend(app: FastAPI, static_dir: Path) -> None:
    assets = static_dir / ASSETS_DIR
    if assets.is_dir():
        app.mount(f"/{ASSETS_DIR}", StaticFiles(directory=assets), name=ASSETS_DIR)
    root_files = {entry.name: entry for entry in static_dir.iterdir() if entry.is_file()} if static_dir.is_dir() else {}
    index = root_files.get(INDEX_FILE)

    @app.get("/{path:path}", include_in_schema=False)
    def serve_frontend(path: str) -> FileResponse:
        if path.startswith(API_PREFIX.lstrip("/")) or index is None:
            raise HTTPException(status_code=404)
        return FileResponse(root_files.get(path, index), headers=REVALIDATE)
