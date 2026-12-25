"""Background work: one queue with priorities, a limit, retries that wait longer each time, and a dead list."""

from __future__ import annotations

import asyncio
import json
import logging
from collections import Counter
from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from datetime import datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel

from .. import clock, config, db
from ..errors import ApiError, not_found
from . import system
from .tasks import today_ends

log = logging.getLogger("lumi")
router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '{}', priority INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'waiting',
  progress REAL NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', tries INTEGER NOT NULL DEFAULT 0,
  max_tries INTEGER NOT NULL DEFAULT 5, run_at TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT);
CREATE INDEX IF NOT EXISTS jobs_due ON jobs(status, run_at);
CREATE TABLE IF NOT EXISTS notifications(
  id TEXT PRIMARY KEY, at TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'info', seen INTEGER NOT NULL DEFAULT 0);
"""
FIRST_WAIT = 10


class Job:
    """What a handler sees. `step` reports progress."""

    def __init__(self, row: db.Row) -> None:
        self.id, self.title, self.tries = row["id"], row["title"], row["tries"]
        self.payload: dict[str, Any] = json.loads(row["payload"])
        self.due = clock.parse(row["run_at"])

    def step(self, progress: float, note: str = "") -> None:
        db.run("UPDATE jobs SET progress=?, note=? WHERE id=?", min(1.0, progress), note, self.id)


Handler = Callable[[Job], Awaitable[str | None]]
handlers: dict[str, Handler] = {}
_mine: ContextVar[int] = ContextVar("job", default=0)
_parked: Counter[int] = Counter()  # jobs that only wait for the user

running: dict[int, asyncio.Task[None]] = {}


class GiveUp(Exception):
    """Trying again will not help."""


def handler(kind: str) -> Callable[[Handler], Handler]:
    def add(fn: Handler) -> Handler:
        handlers[kind] = fn
        return fn

    return add


def parked(on: bool) -> None:
    """A job that waits for an answer gives its place in the queue to others."""
    if job_id := _mine.get():
        _parked[job_id] += 1 if on else -1


def add(kind: str, title: str, detail: str = "", *, priority: int = 1, run_at: datetime | None = None, link: str = "", tries: int = 5, **payload: Any) -> int:  # fmt: skip
    now = clock.iso()
    job_id = db.insert(
        "jobs", kind=kind, title=title, detail=detail, payload=payload, priority=priority, max_tries=tries,
        run_at=clock.iso(run_at) if run_at else now, link=link, created_at=now,
    )  # fmt: skip
    db.bump("jobs")
    return job_id


def notify(title: str, text: str = "", link: str = "", tone: str = "info") -> None:
    db.insert(
        "notifications", id=db.new_id("n"), at=clock.iso(), title=title, text=text, link=link, tone=tone
    )
    db.bump("notifications")


def finish(job_id: int, status: str, **values: Any) -> None:
    db.update("jobs", job_id, status=status, finished_at=clock.iso(), **values)
    db.bump("jobs")


async def _work(row: db.Row) -> None:
    job = Job(row)
    _mine.set(job.id)
    try:
        note = await handlers[row["kind"]](job)
        finish(job.id, "finished", progress=1, note=note or "", error="")
    except asyncio.CancelledError:
        # Cancelled by the user (already marked), or Lumi is closing (then it runs again after the start).
        db.run(
            "UPDATE jobs SET status='waiting', note='Runs again after the restart' WHERE id=? AND status='running'",
            job.id,
        )
        db.bump("jobs")
    except Exception as e:
        why = e.message if isinstance(e, ApiError) else str(e) or type(e).__name__
        if not isinstance(e, (ApiError, GiveUp, OSError, ValueError)):
            log.exception("Job %s failed", job.id)
        if isinstance(e, GiveUp) or row["tries"] >= row["max_tries"]:
            finish(job.id, "dead", error=why)
            notify(f"{row['title']} gave up", why, "/jobs?status=dead", "bad")
        else:
            wait = timedelta(seconds=FIRST_WAIT * 2 ** (row["tries"] - 1))
            finish(job.id, "failed", error=why, run_at=clock.iso(clock.now() + wait))
    finally:
        running.pop(job.id, None)
        _parked.pop(job.id, None)


def start_due() -> list[asyncio.Task[None]]:
    """Start as many due jobs as the limit allows. High priority first, then the oldest."""
    if db.get_kv("jobs_paused", False):
        return []
    free = config.current.get("max_parallel_jobs") - sum(_parked[i] <= 0 for i in running)
    if free <= 0:
        return []
    started = []
    due = db.rows(
        "SELECT * FROM jobs WHERE status IN ('waiting','failed') AND run_at<=? ORDER BY priority DESC, run_at, id LIMIT ?",
        clock.iso(), free,
    )  # fmt: skip
    for row in due:
        row["tries"] += 1
        db.update(
            "jobs",
            row["id"],
            status="running",
            tries=row["tries"],
            started_at=clock.iso(),
            progress=0,
            note="",
            finished_at=None,
        )
        running[row["id"]] = asyncio.create_task(_work(row))
        started.append(running[row["id"]])
    if started:
        db.bump("jobs")
    return started


async def run_all_due() -> None:
    """Run everything that is due now and wait for it (tests and the end of a workflow step)."""
    while tasks := start_due() or list(running.values()):
        await asyncio.gather(*tasks)


async def background() -> None:
    while True:
        try:
            start_due()
        except Exception:
            log.exception("The job queue had a problem")
        await asyncio.sleep(0.4)


def recover() -> None:
    db.run("UPDATE jobs SET status='waiting', note='Lumi was closed while this ran' WHERE status='running'")
    old = clock.iso(clock.now() - timedelta(days=30))
    db.run("DELETE FROM jobs WHERE status IN ('finished','cancelled') AND finished_at<?", old)
    db.run("DELETE FROM notifications WHERE at<?", old)


async def shutdown() -> None:
    tasks = list(running.values())
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


ACTIVE = "(status IN ('running','failed') OR (status='waiting' AND run_at<=?))"


@system.contributors.append
def _status() -> dict[str, Any]:
    return {
        "active_jobs": db.scalar(f"SELECT COUNT(*) FROM jobs WHERE {ACTIVE}", clock.iso()),
        "unseen": db.scalar("SELECT COUNT(*) FROM notifications WHERE seen=0"),
    }


def public(r: db.Row) -> db.Row:
    r.pop("payload", None)
    wait = FIRST_WAIT * 2 ** max(0, r["tries"] - 1) if r["status"] == "failed" else None
    return {**r, "wait_seconds": wait}


@router.get("/jobs")
def list_jobs(
    status: Literal["all", "running", "waiting", "failed", "finished", "dead", "cancelled"] = "all",
    page: int = Query(1, ge=1), size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:  # fmt: skip
    where, args = ("1=1", []) if status == "all" else ("status=?", [status])
    order = "CASE status WHEN 'running' THEN 0 WHEN 'failed' THEN 1 WHEN 'waiting' THEN 2 WHEN 'dead' THEN 3 ELSE 4 END, priority DESC, id DESC"
    day = clock.iso(clock.parse(today_ends()) - timedelta(days=1))
    count = {r["status"]: r["n"] for r in db.rows("SELECT status, COUNT(*) n FROM jobs GROUP BY status")}
    return {
        "items": [public(r) for r in db.rows(f"SELECT * FROM jobs WHERE {where} ORDER BY {order} LIMIT ? OFFSET ?", *args, size, (page - 1) * size)],
        "total": db.scalar(f"SELECT COUNT(*) FROM jobs WHERE {where}", *args), "page": page, "size": size,
        "counts": {k: count.get(k, 0) for k in ("running", "waiting", "failed", "dead", "finished")},
        "finished_today": db.scalar("SELECT COUNT(*) FROM jobs WHERE status='finished' AND finished_at>=?", day),
        "limit": config.current.get("max_parallel_jobs"), "paused": bool(db.get_kv("jobs_paused", False)), "revision": db.revision("jobs"),
    }  # fmt: skip


def _load(job_id: int) -> db.Row:
    row = db.one("SELECT * FROM jobs WHERE id=?", job_id)
    if not row:
        raise not_found("job")
    return row


@router.post("/jobs/{job_id}/cancel")
async def cancel_job(job_id: int) -> db.Row:
    row = _load(job_id)
    if row["status"] not in ("running", "waiting", "failed"):
        raise ApiError(409, "already_done", "This job has already ended.", "Refresh the list.")
    finish(job_id, "cancelled", note="Cancelled by you")
    if task := running.get(job_id):
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    return public(_load(job_id))


@router.post("/jobs/{job_id}/retry")
def retry_job(job_id: int) -> db.Row:
    row = _load(job_id)
    if row["status"] not in ("failed", "dead", "cancelled"):
        raise ApiError(409, "not_failed", "Only a job that failed can run again.", "Refresh the list.")
    # A job from the dead list starts a new round of tries.
    tries = 0 if row["status"] != "failed" else row["tries"]
    db.update("jobs", job_id, status="waiting", run_at=clock.iso(), tries=tries, finished_at=None)
    db.bump("jobs")
    return public(_load(job_id))


class Pause(BaseModel):
    paused: bool


@router.put("/jobs/pause")
def pause_jobs(data: Pause) -> dict[str, bool]:
    db.set_kv("jobs_paused", data.paused)
    db.bump("jobs")
    return {"paused": data.paused}


@router.get("/notifications")
def list_notifications() -> dict[str, Any]:
    return {"items": db.rows("SELECT * FROM notifications ORDER BY at DESC LIMIT 50")}


@router.post("/notifications/seen")
def seen_notifications() -> dict[str, bool]:
    db.run("UPDATE notifications SET seen=1 WHERE seen=0")
    db.bump("notifications")
    return {"ok": True}
