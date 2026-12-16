from fastapi import APIRouter

from bussola.api import (
    ai,
    ai_chat,
    ai_review,
    approvals,
    attachments,
    browser,
    comment_checks,
    compare,
    descriptions,
    directories,
    editor_themes,
    forge,
    health,
    navigation,
    pull_events,
    pulls,
    repos,
    reviews,
    threads,
    units,
    updates,
)

API_PREFIX = "/api"


def build_api_router() -> APIRouter:
    router = APIRouter(prefix=API_PREFIX)
    modules = (
        health,
        updates,
        attachments,
        browser,
        repos,
        directories,
        editor_themes,
        pulls,
        pull_events,
        reviews,
        units,
        compare,
        approvals,
        threads,
        forge,
        navigation,
        ai,
        descriptions,
        ai_review,
        comment_checks,
        ai_chat,
    )
    for module in modules:
        router.include_router(module.router)
    return router
