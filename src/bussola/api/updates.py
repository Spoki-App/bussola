from dataclasses import asdict
from datetime import datetime

from fastapi import APIRouter, Request
from pydantic import BaseModel

from bussola.api.state import app_state

router = APIRouter(tags=["updates"])


class UpdateStatusOut(BaseModel):
    enabled: bool
    current_version: str | None
    latest_version: str | None
    update_available: bool
    release_url: str | None
    update_command: str | None
    checked_at: datetime | None


@router.get("/updates")
async def get_updates(request: Request) -> UpdateStatusOut:
    return UpdateStatusOut(**asdict(app_state(request).updates.status()))
