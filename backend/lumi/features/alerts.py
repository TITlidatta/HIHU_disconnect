"""Alerts: money, files or texts that look unusual."""

from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from typing import Any

from fastapi import APIRouter

from .. import clock, config, db
from . import jobs, usage

log = logging.getLogger("lumi")
router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS alerts(
  id TEXT PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, link TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL UNIQUE, seen INTEGER NOT NULL DEFAULT 0);
"""


def raise_alert(kind: str, title: str, text: str, link: str = "", key: str = "") -> bool:
    """The same thing alerts once a day, not every minute."""
    day = usage.local_day(clock.iso())
    new = (
        db.run(
            "INSERT OR IGNORE INTO alerts VALUES(?,?,?,?,?,?,?,0)",
            db.new_id("w"),
            clock.iso(),
            kind,
            title,
            text,
            link,
            f"{day}|{kind}|{key}",
        ).rowcount
        > 0
    )
    if new:
        jobs.notify(title, text, "/privacy", "bad" if kind == "injection" else "warn")
        db.bump("alerts")
    return new


def money(nano: float) -> str:
    return f"${nano / 1e9:.2f}"


def check() -> None:
    days, since = usage.days_back(15)
    spent = dict.fromkeys(days, 0)
    for r in db.rows("SELECT at, cost_nano FROM calls WHERE at>=? AND cost_nano>0", since):
        day = usage.local_day(r["at"])
        spent[day] = spent.get(day, 0) + r["cost_nano"]
    now = spent.pop(days[-1])
    active = [n for n in spent.values() if n]
    usual = sum(active) / len(active) if active else 0
    limit = config.current.get("daily_limit") * 1e9
    # Small sums are never unusual, and three quiet days are too few to know what is usual.
    if len(active) >= 3 and now > 3 * usual and now > 0.05 * 1e9:
        raise_alert(
            "spend",
            f"Spend is {now / usual:.0f}× higher than usual",
            f"Today {money(now)}. A usual day costs {money(usual)}.",
            "/usage",
        )
    start = usage.days_back(1)[1]
    for r in db.rows(
        "SELECT assistant, SUM(cost_nano) n FROM calls WHERE at>=? AND assistant<>'' GROUP BY assistant",
        start,
    ):
        if r["n"] >= 0.8 * limit:
            raise_alert(
                "limit",
                f"{r['assistant']} is close to its daily limit",
                f"{money(r['n'])} of {money(limit)} today.",
                "/usage",
                r["assistant"],
            )
    month = sum(n for d, n in [*spent.items(), (days[-1], now)] if d[:7] == days[-1][:7])
    budget = config.current.get("monthly_budget") * 1e9
    if month >= budget:
        raise_alert(
            "budget",
            "The monthly budget is used up",
            f"{money(month)} of {money(budget)}.",
            "/usage",
            days[-1][:7],
        )
    hour = clock.iso(clock.now() - timedelta(hours=1))
    for r in db.rows(
        "SELECT who, COUNT(*) n FROM audit WHERE at>=? AND decision='Blocked' AND rule='Folder rule' AND who<>'You' GROUP BY who HAVING n>=3",
        hour,
    ):
        raise_alert(
            "files",
            "Unusual file access",
            f"{r['who']} tried {r['n']} files outside the allowed folders within an hour. All were blocked.",
            "/audit?decision=Blocked",
            r["who"],
        )


async def background() -> None:
    while True:
        try:
            check()
        except Exception:
            log.exception("The alert check had a problem")
        await asyncio.sleep(60)


@router.get("/alerts")
def list_alerts() -> dict[str, Any]:
    return {
        "items": db.rows("SELECT id, at, kind, title, text, link, seen FROM alerts ORDER BY at DESC LIMIT 50")
    }


@router.post("/alerts/{alert_id}/seen")
def seen(alert_id: str) -> dict[str, bool]:
    db.run("UPDATE alerts SET seen=1 WHERE id=?", alert_id)
    db.bump("alerts")
    return {"ok": True}
