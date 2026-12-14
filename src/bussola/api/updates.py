from dataclasses import asdict
from datetime import datetime

from fastapi import APIRouter, Request
from pydantic import BaseModel

from bussola.api.state import AppState, app_state
from bussola.errors import ConflictError
from bussola.self_update import NOT_SERVED, UpdateJob, UpdateState
from bussola.updates import ReleaseNotes

router = APIRouter(tags=["updates"])


class RestartBusyError(ConflictError):
    code = "restart_busy"


class UpdateJobOut(BaseModel):
    state: UpdateState
    output: str
    installed_version: str | None
    error: str | None
    started_at: datetime | None
    finished_at: datetime | None


class UpdateStatusOut(BaseModel):
    enabled: bool
    current_version: str | None
    latest_version: str | None
    update_available: bool
    release_url: str | None
    update_command: str | None
    checked_at: datetime | None
    install_method: str
    can_install: bool
    install_note: str | None
    can_restart: bool
    job: UpdateJobOut


class ReleaseNotesOut(BaseModel):
    version: str
    notes: str
    url: str


class RestartIn(BaseModel):
    force: bool = False


class RestartOut(BaseModel):
    restarting: bool


@router.get("/updates")
async def get_updates(request: Request) -> UpdateStatusOut:
    updates = app_state(request).updates
    installation = updates.updater.installation
    return UpdateStatusOut(
        **asdict(updates.checker.status()),
        install_method=installation.method.value,
        can_install=installation.automatic,
        install_note=installation.note,
        can_restart=updates.restarter.available,
        job=_job_out(updates.updater.job()),
    )


@router.get("/updates/install")
async def get_update_job(request: Request) -> UpdateJobOut:
    return _job_out(app_state(request).updates.updater.job())


@router.get("/updates/notes")
def get_release_notes(request: Request) -> list[ReleaseNotesOut]:
    checker = app_state(request).updates.checker
    if not checker.status().enabled:
        raise ConflictError("The update check is turned off")
    return [_notes_out(notes) for notes in checker.release_notes()]


@router.post("/updates/install")
def install_update(request: Request) -> UpdateJobOut:
    updates = app_state(request).updates
    status = updates.checker.status()
    if not status.enabled:
        raise ConflictError("The update check is turned off")
    if not status.update_available:
        raise ConflictError("bussola is up to date")
    return _job_out(updates.updater.start())


@router.post("/updates/restart")
def restart(body: RestartIn, request: Request) -> RestartOut:
    state = app_state(request)
    if state.updates.updater.job().state != UpdateState.SUCCEEDED:
        raise ConflictError("Install the update before restarting")
    if not state.updates.restarter.available:
        raise ConflictError(NOT_SERVED)
    _stop_running_work(state, force=body.force)
    state.updates.restarter.request()
    return RestartOut(restarting=True)


def _stop_running_work(state: AppState, *, force: bool) -> None:
    running = state.ai_calls.active()
    if running and not force:
        raise RestartBusyError(f"{running} AI action{'s are' if running > 1 else ' is'} running, and restarting stops {'them' if running > 1 else 'it'}")
    state.ai_calls.cancel_all()


def _job_out(job: UpdateJob) -> UpdateJobOut:
    return UpdateJobOut(**asdict(job))


def _notes_out(notes: ReleaseNotes) -> ReleaseNotesOut:
    return ReleaseNotesOut(**asdict(notes))
