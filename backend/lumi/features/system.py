"""Status for the shell (pill, banners, badges) and the settings screen."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from .. import __version__, config, db
from ..clock import iso

router = APIRouter()
STARTED = iso()
# Other features add their own part of the status here.
contributors: list[Any] = []


@router.get("/status")
def status() -> dict[str, Any]:
    cfg = config.current
    body: dict[str, Any] = {
        "version": __version__, "started_at": STARTED, "now": iso(),
        "llm_key": bool(cfg.api_key), "user_name": cfg.get("user_name"),
        "timezone": cfg.get("timezone"), "week_start": cfg.get("week_start"),
        "revisions": {r["name"]: r["n"] for r in db.rows("SELECT * FROM revisions")},
        "dry_run": bool(db.get_kv("dry_run", False)),
        "active_jobs": 0, "pending_approvals": 0, "cost_today_nano": 0, "notices": [],
    }  # fmt: skip
    for add in contributors:
        body.update(add())
    return body


class SettingsChange(BaseModel):
    values: dict[str, str | None]


@router.get("/settings")
def read_settings() -> dict[str, Any]:
    return {"items": config.current.describe()}


@router.put("/settings")
def change_settings(change: SettingsChange) -> dict[str, Any]:
    config.current.change(change.values)
    logging.getLogger("lumi").setLevel(config.current.get("log_level").upper())
    return read_settings()
