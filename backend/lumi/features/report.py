"""Where the cost is heading, as a range, and looking up a run without showing anything private."""

from __future__ import annotations

import calendar as months
import re
from datetime import date, timedelta
from typing import Any

import numpy as np
from fastapi import APIRouter

from .. import clock, config, db
from ..errors import ApiError
from ..timeutil import to_local
from . import runs, usage

router = APIRouter()
LOOK_BACK = 28
ENOUGH = 5  # with fewer full days a forecast would only pretend to know something
ROUNDS = 2000


def _history(today: date) -> list[tuple[date, int]]:
    """Cost of each full day, from the first day Lumi was used on. Days without use count as zero."""
    first = db.scalar("SELECT MIN(at) FROM calls")
    if not first:
        return []
    start = max(date.fromisoformat(usage.local_day(first)), today - timedelta(days=LOOK_BACK))
    # The first day began somewhere in the middle, so it is left out when it is inside the window.
    if start == date.fromisoformat(usage.local_day(first)):
        start += timedelta(days=1)
    per_day: dict[str, int] = {}
    _, since = usage.days_back(LOOK_BACK + 1)
    for r in db.rows("SELECT at, cost_nano FROM calls WHERE at>=?", since):
        day = usage.local_day(r["at"])
        per_day[day] = per_day.get(day, 0) + r["cost_nano"]
    n = (today - start).days
    return [(d := start + timedelta(days=i), per_day.get(d.isoformat(), 0)) for i in range(max(0, n))]


def simulate(history: list[tuple[date, int]], days: list[date], seed: int) -> np.ndarray:
    """ROUNDS possible futures (rows) for the given days (columns).

    Each future first draws its own idea of the past, with repeats, and then draws every day from that idea. So the
    range also grows when there is little data. With two full weeks, weekdays and weekends are drawn apart.
    """
    rng = np.random.default_rng(seed)
    out = np.zeros((ROUNDS, len(days)))
    apart = len(history) >= 14
    for weekend in (False, True) if apart else (None,):
        pool = np.array(
            [c for d, c in history if weekend is None or (d.weekday() >= 5) == weekend], dtype=float
        )
        where = [i for i, d in enumerate(days) if weekend is None or (d.weekday() >= 5) == weekend]
        if not where:
            continue
        ideas = pool[rng.integers(0, len(pool), (ROUNDS, len(pool)))]
        picks = rng.integers(0, len(pool), (ROUNDS, len(where)))
        out[:, where] = np.take_along_axis(ideas, picks, axis=1)
    return out


def _span(values: np.ndarray) -> dict[str, int]:
    low, mid, high = np.percentile(values, [10, 50, 90])
    return {"low": round(low), "mid": round(mid), "high": round(high)}


def _until(first: date, last: date) -> list[date]:
    return [first + timedelta(days=i) for i in range((last - first).days + 1)]


@router.get("/usage/report")
def report() -> dict[str, Any]:
    today = to_local(clock.now(), config.current.get("timezone")).date()
    begin = today.replace(day=1)
    end = today.replace(day=months.monthrange(today.year, today.month)[1])
    _, since = usage.days_back(today.day)
    spent = dict.fromkeys([d.isoformat() for d in _until(begin, today)], 0)
    for r in db.rows("SELECT at, cost_nano FROM calls WHERE at>=?", since):
        day = usage.local_day(r["at"])
        if day in spent:
            spent[day] += r["cost_nano"]
    so_far = sum(spent.values())
    history = _history(today)
    body: dict[str, Any] = {
        "days": [{"day": d, "cost_nano": n} for d, n in spent.items()], "so_far_nano": so_far, "budget_nano": round(config.current.get("monthly_budget") * 1e9),
        "known_days": len(history), "needed_days": ENOUGH, "month_end": end.isoformat(), "month_days": end.day, "enough": len(history) >= ENOUGH,
    }  # fmt: skip
    if not body["enough"]:
        return body
    ahead = _until(today, end)
    futures = simulate(history, ahead, today.toordinal())
    # Today is not over: a possible day can only be as cheap as what was spent already.
    spent_now = spent[today.isoformat()]
    futures[:, 0] = np.maximum(futures[:, 0], spent_now)
    adding = so_far - spent_now + np.cumsum(futures, axis=1)
    totals = np.sort(adding[:, -1])
    middle = np.percentile(adding, 50, axis=0)
    over = np.nonzero(middle > body["budget_nano"])[0]
    quarter = (today.month - 1) // 3 + 1
    q_first = date(today.year + quarter // 4, quarter % 4 * 3 + 1, 1)
    q_last = (q_first + timedelta(days=95)).replace(day=1) - timedelta(days=1)
    q_totals = simulate(history, _until(q_first, q_last), today.toordinal() + 1).sum(axis=1)
    return {
        **body,
        "forecast": [{"day": d.isoformat(), **_span(futures[:, i]), "total": _span(adding[:, i])} for i, d in enumerate(ahead)],
        "month": _span(totals), "over_day": ahead[int(over[0])].isoformat() if len(over) else None,
        # 101 possible month totals from the cheapest to the dearest: the slider needs no question to the backend.
        "outcomes": [round(x) for x in np.percentile(totals, np.arange(101))],
        "quarter": {"name": f"{q_first:%B} to {q_last:%B %Y}", "days": (q_last - q_first).days + 1, **_span(q_totals)},
        "per_day_nano": round(float(np.mean([c for _, c in history]))),
        "weekends_apart": len(history) >= 14,
    }  # fmt: skip


@router.get("/lookup/{text}")
def lookup(text: str) -> dict[str, Any]:
    """What each assistant did in a run, with time and cost. Titles, inputs and results are private and stay out."""
    found = re.fullmatch(r"\s*(?:run)?[\s#-]*(\d{1,15})\s*", text, re.I)
    if not found:
        raise ApiError(422, "invalid", "That is not a run id.", "It looks like run-812.")
    r = runs.load(int(found[1]))
    steps = runs.steps_of(r["id"])
    calls = db.rows("SELECT * FROM calls WHERE run_id=?", str(r["id"]))
    shown = runs.public(r, steps)
    # Only names that Lumi itself gave a step are safe to show. All others may hold the user's own words.
    ours = {x.key: x.label for x in runs.FLOWS[r["kind"]].steps} if r["kind"] in runs.FLOWS else {"answer": "Write the answer"}  # fmt: skip
    kinds = {"bot": "Assistant", "clock": "Trigger", "git-branch": "Condition", "repeat": "Loop", "tag": "Variable", "workflow": "Sub-workflow",
             "shield-check": "Approval", "circle-check": "End"} if r["kind"] == "workflow" else {}  # fmt: skip
    return {
        **{k: shown[k] for k in ("id", "kind", "assistant", "status", "started_at", "finished_at", "ms", "cost_nano", "steps_done", "steps_total")},
        "models": sorted({c["model"] for c in calls}), "calls": len(calls), "tokens": sum(c["input_tokens"] + c["output_tokens"] for c in calls),
        "steps": [{"n": i + 1, "label": ours.get(s["key"]) or kinds.get(s["icon"], "Action"), "icon": s["icon"], "ai": bool(s["ai"]), "status": s["status"], "ms": s["ms"], "cost_nano": s["cost_nano"]} for i, s in enumerate(steps)],
    }  # fmt: skip
