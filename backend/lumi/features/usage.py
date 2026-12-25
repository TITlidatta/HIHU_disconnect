"""One row per model try. Everything about money is summed from here."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, Query

from .. import clock, config, db
from ..timeutil import to_local, to_utc
from . import system

router = APIRouter()

SCHEMA = """
CREATE TABLE IF NOT EXISTS calls(
  id TEXT PRIMARY KEY, at TEXT NOT NULL, purpose TEXT NOT NULL, assistant TEXT NOT NULL, message_id TEXT NOT NULL, run_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL, input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL, cost_nano INTEGER NOT NULL, ms INTEGER NOT NULL, estimated INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS calls_at ON calls(at);
CREATE INDEX IF NOT EXISTS calls_message ON calls(message_id);
CREATE INDEX IF NOT EXISTS calls_run ON calls(run_id);
"""


@system.contributors.append
def _status() -> dict[str, Any]:
    from ..ai.gateway import spent_today

    return {"cost_today_nano": spent_today()}


def of_message(message_id: str) -> dict[str, Any]:
    tries = db.rows("SELECT * FROM calls WHERE message_id=? ORDER BY at, rowid", message_id)
    return {
        "tries": tries, "cost_nano": sum(t["cost_nano"] for t in tries),
        "tokens": sum(t["input_tokens"] + t["output_tokens"] for t in tries),
    }  # fmt: skip


def local_day(at: str) -> str:
    return to_local(clock.parse(at), config.current.get("timezone")).date().isoformat()


def days_back(n: int) -> tuple[list[str], str]:
    """The last n local days, oldest first, and the instant the first one begins."""
    zone = config.current.get("timezone")
    today = to_local(clock.now(), zone).date()
    days = [(today - timedelta(days=i)).isoformat() for i in range(n - 1, -1, -1)]
    return days, clock.iso(to_utc(datetime.fromisoformat(days[0]), zone))


def _group(rows: list[db.Row], key: str) -> list[dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for r in rows:
        g = out.setdefault(r[key] or "Other", {"name": r[key] or "Other", "cost_nano": 0, "calls": 0})
        g["cost_nano"] += r["cost_nano"]
        g["calls"] += 1
    return sorted(out.values(), key=lambda g: -g["cost_nano"])


@router.get("/usage")
def summary(days: int = Query(7, ge=1, le=90)) -> dict[str, Any]:
    names, since = days_back(max(days, 31))
    rows = db.rows(
        "SELECT at, purpose, assistant, model, status, message_id, cost_nano, input_tokens, output_tokens FROM calls WHERE at>=?",
        since,
    )
    for r in rows:
        r["day"] = local_day(r["at"])
    month, today = names[-1][:7], names[-1]

    def part(chosen: list[db.Row]) -> dict[str, int]:
        return {"cost_nano": sum(r["cost_nano"] for r in chosen), "calls": len(chosen), "failed": sum(r["status"] == "failed" for r in chosen),
                "tokens": sum(r["input_tokens"] + r["output_tokens"] for r in chosen)}  # fmt: skip

    shown = names[-days:]
    inside = [r for r in rows if r["day"] >= shown[0]]
    per_day: dict[str, int] = dict.fromkeys(shown, 0)
    for r in inside:
        per_day[r["day"]] += r["cost_nano"]
    failed = [r for r in inside if r["status"] in ("failed", "dropped")]
    return {
        "today": part([r for r in rows if r["day"] == today]), "week": part([r for r in rows if r["day"] >= names[-7]]),
        "month": part([r for r in rows if r["day"].startswith(month)]), "failed": part(failed),
        "budget_nano": round(config.current.get("monthly_budget") * 1e9),
        "days": [{"day": d, "cost_nano": n} for d, n in per_day.items()], "total_nano": sum(per_day.values()),
        "by_assistant": _group(inside, "assistant"), "by_model": _group(inside, "model"),
    }  # fmt: skip


@router.get("/usage/messages")
def messages(page: int = Query(1, ge=1), size: int = Query(10, ge=1, le=100)) -> dict[str, Any]:
    """Replies with every try behind them."""
    sql = "FROM messages m JOIN chats c ON c.id=m.chat_id WHERE m.role='assistant' AND EXISTS(SELECT 1 FROM calls k WHERE k.message_id=m.id)"
    items = db.rows(
        f"SELECT m.id, m.chat_id, c.title, m.at, m.model, m.status {sql} ORDER BY m.at DESC, m.rowid DESC LIMIT ? OFFSET ?",
        size,
        (page - 1) * size,
    )
    return {
        "items": [{**i, **of_message(i["id"])} for i in items],
        "total": db.scalar(f"SELECT COUNT(*) {sql}"),
        "page": page,
        "size": size,
    }
