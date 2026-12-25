"""Reminders and the daily briefing. Each has one waiting job; missed work follows a rule the user can see."""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator

from .. import clock, config, db
from ..errors import not_found
from ..timeutil import FMT, day_words, parse_local, repeat_days, repeat_words, to_local, to_utc
from . import calendar, jobs
from .calendar import Repeat

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS reminders(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, start_local TEXT NOT NULL, tz TEXT NOT NULL, repeat TEXT,
  missed TEXT NOT NULL DEFAULT 'late', next_at TEXT, last_note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS briefings(
  day TEXT PRIMARY KEY, at TEXT NOT NULL, ms INTEGER NOT NULL, body TEXT NOT NULL, late_for TEXT NOT NULL DEFAULT '');
"""
# A little late is normal; more than this means the computer was off.
GRACE = timedelta(minutes=2)
LATEST = "12:00"


class ReminderIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    start_local: str
    tz: str | None = None
    repeat: Repeat | None = None
    missed: Literal["late", "merge", "drop"] = "late"

    @field_validator("start_local")
    @classmethod
    def real_time(cls, v: str) -> str:
        try:
            return parse_local(v).strftime(FMT)
        except ValueError:
            raise ValueError("That date or time does not exist") from None


def _next(r: db.Row, after: datetime) -> datetime | None:
    """The first time after `after` that the reminder is due."""
    start, repeat = parse_local(r["start_local"]), json.loads(r["repeat"]) if r["repeat"] else None
    first = max(start.date(), to_local(after, r["tz"]).date() - timedelta(days=1))
    for day in repeat_days(start.date(), repeat, first, first + timedelta(days=2 if not repeat else 1500)):
        at = to_utc(datetime.combine(day, start.time()), r["tz"])
        if at > after:
            return at
    return None


def _schedule(r: db.Row, after: datetime) -> None:
    db.run(
        "DELETE FROM jobs WHERE kind='reminder' AND status='waiting' AND json_extract(payload,'$.reminder')=?",
        r["id"],
    )
    at = _next(r, after)
    db.update("reminders", r["id"], next_at=clock.iso(at) if at else None)
    if at:
        jobs.add(
            "reminder",
            f"Reminder · {r['title']}",
            public(r)["words"],
            run_at=at,
            link="/jobs/schedule",
            reminder=r["id"],
        )
    db.bump("reminders")


def public(r: db.Row) -> db.Row:
    repeat = json.loads(r["repeat"]) if r["repeat"] else None
    return {**r, "repeat": repeat, "words": repeat_words(repeat) or "once"}


def create(data: ReminderIn) -> db.Row:
    reminder_id = db.new_id("m")
    values = data.model_dump(mode="json")
    values["tz"] = values["tz"] or calendar.user_zone()
    db.insert("reminders", id=reminder_id, **values, created_at=clock.iso())
    row = _load(reminder_id)
    _schedule(row, clock.now() - timedelta(minutes=1))
    return public(_load(reminder_id))


def _load(reminder_id: str) -> db.Row:
    row = db.one("SELECT * FROM reminders WHERE id=?", reminder_id)
    if not row:
        raise not_found("reminder")
    return row


@jobs.handler("reminder")
async def _remind(job: jobs.Job) -> str:
    r = db.one("SELECT * FROM reminders WHERE id=?", job.payload["reminder"])
    if not r:
        return "The reminder was deleted"
    now, zone = clock.now(), r["tz"]
    missed: list[datetime] = []
    at: datetime | None = job.due
    while at and at <= now and len(missed) < 500:
        missed.append(at)
        at = _next(r, at)

    def words(t: datetime) -> str:
        local = to_local(t, zone)
        return f"{day_words(local.date())} {local:%H:%M}"

    late = [t for t in missed if now - t > GRACE]
    if not late:
        jobs.notify(r["title"], f"Reminder for {words(job.due)}", "/jobs/schedule")
        note = "Delivered"
    elif r["missed"] == "drop":
        if len(missed) > len(late):
            jobs.notify(r["title"], f"Reminder for {words(missed[-1])}", "/jobs/schedule")
        note = f"Missed {words(late[-1])}. Dropped, as you chose."
    elif r["missed"] == "merge" and len(missed) > 1:
        note = f"Missed {len(late)} times since {words(late[0])}. Shown once."
        jobs.notify(r["title"], note, "/jobs/schedule", "warn")
    else:
        for t in missed[-10:]:
            jobs.notify(r["title"], f"Late: this was due {words(t)}", "/jobs/schedule", "warn")
        note = f"Missed {words(late[-1])}. Delivered late at {to_local(now, zone):%H:%M}."
    db.update("reminders", r["id"], last_note=note)
    _schedule(r, now)
    return note


# ---- briefing ----
def _briefing_at(day: date) -> datetime:
    return to_utc(
        datetime.combine(day, datetime.strptime(config.current.get("briefing_time"), "%H:%M").time()),
        calendar.user_zone(),
    )


def schedule_briefing() -> None:
    db.run("DELETE FROM jobs WHERE kind='briefing' AND status='waiting'")
    if not db.get_kv("briefing_on", True):
        return
    zone, now = calendar.user_zone(), clock.now()
    today = to_local(now, zone).date()
    done = db.one("SELECT 1 FROM briefings WHERE day=?", today.isoformat())
    day = today
    # Off this morning: run late, but not after noon.
    if done or (now > _briefing_at(today) + GRACE and to_local(now, zone).strftime("%H:%M") >= LATEST):
        day = today + timedelta(days=1)
    jobs.add(
        "briefing",
        "Daily briefing",
        f"{config.current.get('briefing_time')} daily",
        run_at=_briefing_at(day),
        link="/jobs/schedule",
    )


def build(day: date) -> dict[str, Any]:
    """Made from the user's own data, without a model: free, private, and it works offline."""
    zone = calendar.user_zone()
    start = to_utc(datetime.combine(day, datetime.min.time()), zone)
    end = to_utc(datetime.combine(day + timedelta(days=1), datetime.min.time()), zone)
    events = calendar.between(start, end)
    due = db.rows("SELECT id, title, project, due_at, priority FROM tasks WHERE deleted_at IS NULL AND done=0 AND due_at<? ORDER BY due_at", clock.iso(end))  # fmt: skip
    return {
        "events": [{"title": e["title"], "start": e["start"], "all_day": e["all_day"], "clashes": e["clashes"], "id": e["event_id"], "day": e["day"]} for e in events],
        "due": [t for t in due if t["due_at"] >= clock.iso(start)], "late": [t for t in due if t["due_at"] < clock.iso(start)],
        "failed_jobs": db.scalar("SELECT COUNT(*) FROM jobs WHERE status='dead'"),
    }  # fmt: skip


@jobs.handler("briefing")
async def _brief(job: jobs.Job) -> str:
    started, zone = clock.now(), calendar.user_zone()
    local = to_local(started, zone)
    was_due, late_for = to_local(job.due, zone), ""
    if started - job.due > GRACE:
        late_for = f"{was_due:%A} {was_due:%H:%M}. It ran at {local:%H:%M} on start-up."
    too_late = late_for and (was_due.date() != local.date() or local.strftime("%H:%M") >= LATEST)
    if too_late and local.strftime("%H:%M") >= LATEST:
        db.set_kv(
            "briefing_missed", f"{was_due:%A} {was_due:%H:%M}. It was after {LATEST}, so it was skipped."
        )
        schedule_briefing()
        return "Missed, and too late to run"
    body = build(local.date())
    ms = int((clock.now() - started).total_seconds() * 1000)
    db.run(
        "INSERT OR REPLACE INTO briefings VALUES(?,?,?,?,?)",
        local.date().isoformat(),
        clock.iso(started),
        ms,
        json.dumps(body),
        late_for,
    )
    if late_for:
        db.set_kv("briefing_missed", late_for)
    n = len(body["events"])
    jobs.notify(
        "Your briefing is ready",
        f"{n} {'event' if n == 1 else 'events'}, {len(body['due'])} due today, {len(body['late'])} late",
        "/jobs/schedule",
    )
    db.bump("reminders")
    schedule_briefing()
    return f"{n} events, {len(body['due'])} tasks due"


def recover() -> None:
    schedule_briefing()


class BriefingSwitch(BaseModel):
    on: bool


@router.get("/reminders")
def list_reminders() -> dict[str, Any]:
    last = db.one("SELECT * FROM briefings ORDER BY day DESC LIMIT 1")
    return {
        "items": [public(r) for r in db.rows("SELECT * FROM reminders ORDER BY next_at IS NULL, next_at")],
        "briefing": {
            "on": bool(db.get_kv("briefing_on", True)), "time": config.current.get("briefing_time"), "until": LATEST,
            "last": {**last, "body": json.loads(last["body"])} if last else None, "missed": db.get_kv("briefing_missed", ""),
        },
        "revision": db.revision("reminders"),
    }  # fmt: skip


@router.post("/reminders", status_code=201)
def create_reminder(data: ReminderIn) -> db.Row:
    return create(data)


@router.put("/reminders/{reminder_id}")
def edit_reminder(reminder_id: str, data: ReminderIn) -> db.Row:
    _load(reminder_id)
    values = data.model_dump(mode="json", exclude_none=True)
    db.update("reminders", reminder_id, **{"repeat": None, **values}, last_note="")
    _schedule(_load(reminder_id), clock.now() - timedelta(minutes=1))
    return public(_load(reminder_id))


@router.delete("/reminders/{reminder_id}")
def delete_reminder(reminder_id: str) -> dict[str, bool]:
    _load(reminder_id)
    db.run(
        "DELETE FROM jobs WHERE kind='reminder' AND status='waiting' AND json_extract(payload,'$.reminder')=?",
        reminder_id,
    )
    db.run("DELETE FROM reminders WHERE id=?", reminder_id)
    db.bump("reminders")
    return {"ok": True}


@router.put("/briefing")
def switch_briefing(data: BriefingSwitch) -> dict[str, bool]:
    db.set_kv("briefing_on", data.on)
    schedule_briefing()
    db.bump("reminders")
    return {"on": data.on}


@router.post("/briefing/run")
def run_briefing() -> dict[str, int]:
    return {
        "job": jobs.add("briefing", "Daily briefing", "Started by you", priority=2, link="/jobs/schedule")
    }
