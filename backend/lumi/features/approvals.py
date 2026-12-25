"""Approvals: risky actions wait for a yes. No answer in time is a no. A dry run only writes down what would happen."""

from __future__ import annotations

import asyncio
import json
from datetime import timedelta
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from fastapi.responses import FileResponse
from pydantic import BaseModel

from .. import clock, config, db
from ..errors import ApiError, not_found
from . import audit, jobs, system

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS approvals(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, who TEXT NOT NULL, asked TEXT NOT NULL, icon TEXT NOT NULL, lines TEXT NOT NULL, rule TEXT NOT NULL,
  rule_words TEXT NOT NULL, risk TEXT NOT NULL, risk_words TEXT NOT NULL, link TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'waiting',
  at TEXT NOT NULL, expires_at TEXT NOT NULL, decided_at TEXT);
CREATE INDEX IF NOT EXISTS approvals_status ON approvals(status);
CREATE TABLE IF NOT EXISTS planned(
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, who TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL, title TEXT NOT NULL,
  icon TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', result TEXT NOT NULL DEFAULT '');
"""
waiting: dict[str, asyncio.Event] = {}


@system.contributors.append
def _status() -> dict[str, Any]:
    return {
        "pending_approvals": db.scalar(
            "SELECT COUNT(*) FROM approvals WHERE status='waiting' AND expires_at>?", clock.iso()
        )
    }


def create(
    *,
    title: str,
    who: str,
    asked: str,
    icon: str,
    lines: list[list[str]],
    rule: str,
    rule_words: str,
    risk: str,
    risk_words: str,
    link: str,
    minutes: int = 0,
) -> str:
    approval_id = db.new_id("o")
    ends = clock.now() + timedelta(minutes=minutes or config.current.get("approval_minutes"))
    db.insert(
        "approvals", id=approval_id, title=title, who=who, asked=asked[:500], icon=icon, lines=lines, rule=rule, rule_words=rule_words,
        risk=risk, risk_words=risk_words, link=link, at=clock.iso(), expires_at=clock.iso(ends),
    )  # fmt: skip
    waiting[approval_id] = asyncio.Event()
    db.bump("approvals")
    jobs.notify(f"{who} needs your OK", title, "/approvals", "warn")
    return approval_id


async def wait(approval_id: str) -> str:
    """approved, denied, would (keep it as a dry run) or expired. Being cancelled takes the request back."""
    event = waiting[approval_id]
    jobs.parked(True)
    try:
        while (row := load(approval_id))["status"] == "waiting":
            left = (clock.parse(row["expires_at"]) - clock.now()).total_seconds()
            if left <= 0:
                _close(approval_id, "expired")
                break
            try:
                await asyncio.wait_for(event.wait(), min(left, 1))
            except TimeoutError:
                continue
        return load(approval_id)["status"]
    except asyncio.CancelledError:
        _close(approval_id, "cancelled")
        raise
    finally:
        jobs.parked(False)
        waiting.pop(approval_id, None)


def _close(approval_id: str, status: str) -> bool:
    done = (
        db.run(
            "UPDATE approvals SET status=?, decided_at=? WHERE id=? AND status='waiting'",
            status,
            clock.iso(),
            approval_id,
        ).rowcount
        > 0
    )
    db.bump("approvals")
    return done


def recover() -> None:
    """What waited while Lumi closed was never answered, so it counts as a no."""
    for r in db.rows("SELECT id, title, who, rule FROM approvals WHERE status='waiting'"):
        _close(r["id"], "expired")
        audit.write(r["who"], r["title"], "Expired", r["rule"], "Lumi was closed before you answered")


def load(approval_id: str) -> db.Row:
    row = db.one("SELECT * FROM approvals WHERE id=?", approval_id)
    if not row:
        raise not_found("request")
    return row


def public(r: db.Row) -> dict[str, Any]:
    late = r["status"] == "waiting" and r["expires_at"] <= clock.iso()
    return {**r, "lines": json.loads(r["lines"]), "status": "expired" if late else r["status"]}


class Answer(BaseModel):
    approve: bool
    dry: bool = False  # not now, but keep it on the dry-run list


@router.get("/approvals")
def list_approvals() -> dict[str, Any]:
    items = [public(r) for r in db.rows("SELECT * FROM approvals ORDER BY at DESC LIMIT 100")]
    open_ = [i for i in items if i["status"] == "waiting"]
    planned = db.rows("SELECT * FROM planned WHERE status='open' ORDER BY id LIMIT 200")
    return {
        "waiting": open_[::-1], "past": [i for i in items if i["status"] != "waiting"], "dry_run": bool(db.get_kv("dry_run", False)),
        "planned": [{k: p[k] for k in ("id", "at", "who", "title", "icon", "note")} for p in planned], "now": clock.iso(),
        "outbox": [{"name": f.name, "at": clock.iso(clock.datetime.fromtimestamp(f.stat().st_mtime, clock.UTC))} for f in _outbox_files()], "folder": str(outbox()),
    }  # fmt: skip


@router.post("/approvals/{approval_id}")
def answer(approval_id: str, data: Answer) -> dict[str, Any]:
    r = public(load(approval_id))
    if (
        r["status"] != "waiting"
        or approval_id not in waiting
        or not _close(approval_id, "approved" if data.approve else "would" if data.dry else "denied")
    ):
        text = (
            "This request has expired. That counts as a no."
            if r["status"] in ("expired", "waiting")
            else "This request was already answered."
        )
        raise ApiError(409, "closed", text, "Ask Lumi again if you still want it.")
    waiting[approval_id].set()
    return public(load(approval_id))


# ---- dry run ----
class DryRun(BaseModel):
    on: bool


class Pick(BaseModel):
    ids: list[int]


@router.put("/dry-run")
def switch(data: DryRun) -> dict[str, bool]:
    db.set_kv("dry_run", data.on)
    audit.write("You", f"Turn dry run {'on' if data.on else 'off'}", "Allowed")
    db.bump("approvals")
    return {"on": data.on}


def plan(who: str, tool: str, args: dict[str, Any], title: str, icon: str, note: str) -> None:
    db.insert("planned", at=clock.iso(), who=who, tool=tool, args=args, title=title, icon=icon, note=note)
    db.bump("approvals")


@router.post("/planned/run")
async def run_planned(data: Pick) -> dict[str, Any]:
    """Does for real what a dry run listed. Rules and approvals still apply."""
    from ..ai import gate, gateway, tools

    if db.get_kv("dry_run", False):
        raise ApiError(409, "dry_run", "Dry run is still on.", "Turn it off first.")
    have, out = tools.available(), []
    for item_id in data.ids:
        p = db.one("SELECT * FROM planned WHERE id=? AND status='open'", item_id)
        if not p:
            continue
        db.update("planned", item_id, status="running")
        ok, text = False, "This tool does not exist any more."
        try:
            if p["tool"] in have:
                ctx = gateway.Ctx("planned", p["who"], asked="You chose “Run it for real”")
                done = await gate.perform(have[p["tool"]], json.loads(p["args"]), ctx)
                ok, text = done.ok, done.text
        finally:
            db.update("planned", item_id, status="done" if ok else "open", result=text)
        out.append({"id": item_id, "ok": ok, "text": text})
    db.bump("approvals")
    return {"results": out}


@router.post("/planned/clear")
def clear_planned() -> dict[str, bool]:
    db.run("UPDATE planned SET status='dropped' WHERE status='open'")
    db.bump("approvals")
    return {"ok": True}


# ---- outbox: what an approved "send" leaves for the user's own mail program ----
def outbox() -> Path:
    folder = config.current.data_dir / "outbox"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _outbox_files() -> list[Path]:
    return sorted((f for f in outbox().iterdir() if f.is_file()), key=lambda f: -f.stat().st_mtime)[:50]


@router.get("/outbox/{name}")
def outbox_file(name: str) -> FileResponse:
    found = next((f for f in _outbox_files() if f.name == name), None)
    if not found:
        raise not_found("file")
    return FileResponse(found, media_type="application/octet-stream", filename=found.name)
