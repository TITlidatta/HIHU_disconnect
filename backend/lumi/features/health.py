"""Is it safe to run: daily copies of the database, recovery after a crash, and crash reports that never leave by themselves."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import platform
import re
import sqlite3
import time
import traceback
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import __version__, clock, config, db
from . import audit

log = logging.getLogger("lumi")
router = APIRouter()
KEEP = 7
CODE = Path(__file__).resolve().parents[1]


# ---- copies ----
def _folder() -> Path:
    return config.current.data_dir / "backups"


def copies() -> list[Path]:
    return sorted(_folder().glob("lumi-*.db")) if _folder().is_dir() else []


def back_up() -> Path:
    """A complete copy while Lumi goes on working. It only gets its real name when it is whole."""
    _folder().mkdir(parents=True, exist_ok=True)
    target = _folder() / f"lumi-{clock.iso()[:10]}.db"
    half = target.with_suffix(".part")
    half.unlink(missing_ok=True)
    copy = sqlite3.connect(half)
    try:
        db.conn().backup(copy)
        if copy.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            raise sqlite3.DatabaseError("The copy is damaged")
    finally:
        copy.close()
    os.replace(half, target)
    db.set_kv("last_backup", clock.iso())
    for old in copies()[:-KEEP]:
        old.unlink(missing_ok=True)
    return target


async def background() -> None:
    while True:
        try:
            if not (_folder() / f"lumi-{clock.iso()[:10]}.db").exists():
                await asyncio.to_thread(back_up)
        except Exception:
            log.exception("The daily copy did not work")
        await asyncio.sleep(600)


# ---- recovery ----
def starting() -> float:
    """Called before the other features repair what was cut off."""
    return time.perf_counter()


def started(begun: float) -> None:
    if db.get_kv("open", False):
        ms = round((time.perf_counter() - begun) * 1000)
        db.set_kv("last_recovery", {"at": clock.iso(), "ms": ms})
    db.set_kv("open", True)


def shutdown() -> None:
    db.set_kv("open", False)


# ---- crash reports ----
def _place(e: BaseException) -> str:
    """The last line of Lumi's own code. No message: it could hold private words."""
    for f in reversed(traceback.extract_tb(e.__traceback__)):
        path = Path(f.filename)
        if path.is_relative_to(CODE):
            return f"{path.relative_to(CODE).as_posix()}:{f.lineno} in {f.name}"
    return "outside Lumi"


def _screen(path: str) -> str:
    """/chat/c1f0a2 becomes /chat/…, so no id of the user's data is in it. Only plain words stay."""
    parts = path.split("?")[0].split("/")
    return "/".join(p if re.fullmatch(r"[a-z-]{0,20}", p) else "…" for p in parts)[:200]


def _report(where: str, kind: str, step: str, screen: str) -> dict[str, Any]:
    return {
        "at": clock.iso()[:16] + "Z", "part": where, "error": kind[:80], "step": step[:200], "screen": _screen(screen),
        "lumi": __version__, "system": f"{platform.system()} {platform.release()}", "python": platform.python_version(),
    }  # fmt: skip


def _keep(report: dict[str, Any]) -> None:
    db.set_kv("last_crash", report)
    if db.get_kv("crash_reports", False):
        folder = config.current.data_dir / "crash-reports"
        folder.mkdir(parents=True, exist_ok=True)
        name = f"crash-{re.sub(r'[^0-9]', '', clock.iso())[:17]}.json"
        (folder / name).write_text(json.dumps(report, indent=2), "utf-8")
        for old in sorted(folder.glob("crash-*.json"))[:-50]:
            old.unlink(missing_ok=True)


def on_crash(e: Exception, path: str) -> None:
    try:
        _keep(_report("backend", type(e).__name__, _place(e), path))
    except Exception:
        log.warning("The crash could not be written down")


# ---- routes ----
class On(BaseModel):
    on: bool


class ScreenCrash(BaseModel):
    error: str = Field(max_length=80, pattern=r"^[A-Za-z]{1,80}$")
    screen: str = Field(max_length=300)


@router.get("/health")
def health() -> dict[str, Any]:
    folder = config.current.data_dir / "crash-reports"
    return {
        "state": "ok" if db.scalar("PRAGMA quick_check") == "ok" else "damaged", "last_backup": db.get_kv("last_backup"), "backups": len(copies()),
        "last_recovery": db.get_kv("last_recovery"), "crash_reports": db.get_kv("crash_reports", False), "last_crash": db.get_kv("last_crash"),
        "crash_folder": str(folder), "crash_files": len(list(folder.glob("crash-*.json"))) if folder.is_dir() else 0,
        "example": _report("backend", "ValueError", "features/calendar.py:120 in read_events", "/calendar/week"),
    }  # fmt: skip


@router.post("/health/backup")
async def backup_now() -> dict[str, Any]:
    await asyncio.to_thread(back_up)
    return health()


@router.put("/health/crash-reports")
def switch(data: On) -> dict[str, Any]:
    db.set_kv("crash_reports", data.on)
    audit.write("You", f"Switch crash reports {'on' if data.on else 'off'}", "Allowed")
    return health()


@router.post("/health/crash")
def from_screen(data: ScreenCrash) -> dict[Literal["ok"], bool]:
    """A screen stopped working. Only the kind of error and the area come along."""
    _keep(_report("web app", data.error, "a screen", data.screen))
    return {"ok": True}
