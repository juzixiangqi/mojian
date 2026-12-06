from __future__ import annotations

from fastapi import APIRouter

from ..plugins.manager import plugin_manager

router = APIRouter(tags=["plugins"])


@router.get("/plugins")
def list_plugins() -> list[dict]:
    return plugin_manager.statuses()
