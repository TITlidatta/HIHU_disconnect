"""Events: repeats with exceptions, clashes, two time zones, and dates typed in words."""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, field_validator, model_validator

from .. import clock, config, db
from ..errors import ApiError, conflict, invalid, not_found
from ..timeutil import (
    DAYS,
    FMT,
    NotUnderstood,
    clock_change,
    day_words,
    parse_local,
    repeat_days,
    repeat_words,
    to_local,
    to_utc,
    understand,
    zone_abbr,
)  # fmt: skip

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS events(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, start_local TEXT NOT NULL, tz TEXT NOT NULL, end_local TEXT NOT NULL,
  end_tz TEXT NOT NULL, all_day INTEGER NOT NULL DEFAULT 0, repeat TEXT, project TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '', people TEXT NOT NULL DEFAULT '[]', version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS event_exceptions(
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, day TEXT NOT NULL, kind TEXT NOT NULL,
  title TEXT, start_local TEXT, end_local TEXT, reason TEXT NOT NULL DEFAULT '', PRIMARY KEY(event_id, day));
"""


class Repeat(BaseModel):
    freq: Literal["daily", "weekly", "monthly", "yearly"]
    interval: int = Field(1, ge=1, le=99)
    days: list[str] | None = None
    until: date | None = None

    @field_validator("days")
    @classmethod
    def known_days(cls, v: list[str] | None) -> list[str] | None:
        if v and any(d not in DAYS for d in v):
            raise ValueError("Unknown weekday")
        return sorted(set(v), key=DAYS.index) if v else None


class EventIn(BaseModel):
    title: str = Field(max_length=200)
    start_local: str
    end_local: str
    tz: str
    end_tz: str | None = None
    all_day: bool = False
    repeat: Repeat | None = None
    project: str = Field("", max_length=60)
    location: str = Field("", max_length=200)
    people: list[str] = Field(default_factory=list, max_length=100)

    @field_validator("title")
    @classmethod
    def has_title(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Give the event a title")
        return v.strip()

    @field_validator("start_local", "end_local")
    @classmethod
    def real_time(cls, v: str) -> str:
        try:
            return parse_local(v).strftime(FMT)
        except ValueError:
            raise ValueError("That date or time does not exist") from None

    @field_validator("tz", "end_tz")
    @classmethod
    def real_zone(cls, v: str | None) -> str | None:
        try:
            return v and ZoneInfo(v).key
        except Exception:
            raise ValueError("Unknown time zone") from None

    @model_validator(mode="after")
    def ends_later(self) -> EventIn:
        self.end_tz = self.end_tz or self.tz
        if to_utc(parse_local(self.end_local), self.end_tz) < to_utc(parse_local(self.start_local), self.tz):
            raise ValueError("The event ends before it starts")
        return self

    def columns(self) -> dict[str, Any]:
        data = self.model_dump(mode="json")
        data["repeat"] = json.dumps(data["repeat"]) if data["repeat"] else None
        return data


class EventEdit(EventIn):
    version: int
    scope: Literal["this", "following", "all"] = "all"
    day: date | None = None  # the original day of the event that was opened


class Phrase(BaseModel):
    text: str = Field(max_length=200)
    tz: str | None = None


def user_zone() -> str:
    return config.current.get("timezone")


def load(event_id: str) -> db.Row:
    row = db.one("SELECT * FROM events WHERE id=?", event_id)
    if not row:
        raise not_found("event")
    return _parse(row)


def _parse(row: db.Row) -> db.Row:
    return {**row, "repeat": json.loads(row["repeat"]) if row["repeat"] else None, "people": json.loads(row["people"]), "all_day": bool(row["all_day"])}  # fmt: skip


def exceptions(event_id: str) -> dict[str, db.Row]:
    return {
        r["day"]: r for r in db.rows("SELECT * FROM event_exceptions WHERE event_id=? ORDER BY day", event_id)
    }


def occurrences(e: db.Row, first: datetime, last: datetime) -> list[dict[str, Any]]:
    """Every time the event happens between two instants, in UTC, with exceptions applied."""
    start0, end0 = parse_local(e["start_local"]), parse_local(e["end_local"])
    span, spare = end0.date() - start0.date(), timedelta(days=2 + (end0.date() - start0.date()).days)
    known = exceptions(e["id"]) if e["repeat"] and e.get("id") else {}
    days = set(repeat_days(start0.date(), e["repeat"], (first - spare).date(), (last + spare).date()))
    # A moved day may land in this range from outside it, but only while the series still reaches that day.
    until = (e["repeat"] or {}).get("until") or "9999-12-31"
    days |= {date.fromisoformat(d) for d, x in known.items() if x["kind"] == "moved" and d <= until}
    out = []
    for day in sorted(days):
        x = known.get(day.isoformat())
        if x and x["kind"] == "skipped":
            continue
        title, s = e["title"], datetime.combine(day, start0.time())
        end = datetime.combine(day + span, end0.time())
        if x:
            title, s, end = x["title"] or title, parse_local(x["start_local"]), parse_local(x["end_local"])
        s_utc, e_utc = to_utc(s, e["tz"]), to_utc(end, e["end_tz"])
        if e["all_day"]:
            # An all-day event is that day wherever the user is.
            s_utc = to_utc(datetime.combine(s.date(), datetime.min.time()), user_zone())
            e_utc = to_utc(datetime.combine(end.date() + timedelta(days=1), datetime.min.time()), user_zone())
        if s_utc < last and (e_utc > first or s_utc == e_utc >= first):
            out.append({
                "event_id": e.get("id", ""), "day": day.isoformat(), "title": title, "start": clock.iso(s_utc), "end": clock.iso(e_utc),
                "start_local": s.strftime(FMT), "end_local": end.strftime(FMT), "tz": e["tz"], "end_tz": e["end_tz"],
                "all_day": e["all_day"], "repeats": bool(e["repeat"]), "exception": x["kind"] if x else None,
                "project": e["project"], "location": e["location"], "people": e["people"], "version": e.get("version", 0), "clashes": [],
            })  # fmt: skip
    return out


def between(first: datetime, last: datetime) -> list[dict[str, Any]]:
    items = [
        o
        for r in db.rows("SELECT * FROM events WHERE deleted_at IS NULL")
        for o in occurrences(_parse(r), first, last)
    ]
    items.sort(key=lambda o: (o["start"], o["title"]))
    timed = [o for o in items if not o["all_day"]]
    for i, a in enumerate(timed):
        for b in timed[i + 1 :]:
            if b["start"] >= a["end"]:
                break
            if a["start"] < b["end"]:
                a["clashes"].append(b["title"])
                b["clashes"].append(a["title"])
    return items


def create(data: EventIn) -> db.Row:
    now, event_id = clock.iso(), db.new_id("e")
    db.insert("events", id=event_id, **data.columns(), created_at=now, updated_at=now)
    db.bump("events")
    return load(event_id)


def _touch(event_id: str, version: int, **values: Any) -> None:
    db.update("events", event_id, **values, version=version + 1, updated_at=clock.iso())
    db.bump("events")


def _shift(e: db.Row, day: date, data: EventIn) -> dict[str, str]:
    """An edit made on one day of the series, moved back to the first day of the series."""
    first = parse_local(e["start_local"]).date()
    delta = parse_local(data.start_local).date() - day
    span = parse_local(data.end_local).date() - parse_local(data.start_local).date()
    start = datetime.combine(first + delta, parse_local(data.start_local).time())
    return {
        "start_local": start.strftime(FMT),
        "end_local": datetime.combine(start.date() + span, parse_local(data.end_local).time()).strftime(FMT),
    }


def _is_day_of(e: db.Row, day: date) -> bool:
    return day in repeat_days(parse_local(e["start_local"]).date(), e["repeat"], day, day)


def edit(event_id: str, data: EventEdit) -> db.Row:
    with db.tx():
        e = load(event_id)
        if e["version"] != data.version:
            raise conflict("event", e)
        columns = EventIn(**data.model_dump(exclude={"version", "scope", "day"})).columns()
        first = parse_local(e["start_local"]).date()
        day = data.day or first
        if not e["repeat"]:
            _touch(event_id, e["version"], **columns)
            return load(event_id)
        if not _is_day_of(e, day):
            raise ApiError(
                404, "not_found", "This event does not happen on that day.", "Refresh the calendar."
            )
        if data.scope == "this":
            db.run(
                "INSERT OR REPLACE INTO event_exceptions VALUES(?,?,?,?,?,?,?)",
                event_id, day.isoformat(), "moved", data.title, data.start_local, data.end_local, "",
            )  # fmt: skip
            _touch(event_id, e["version"])
            return load(event_id)
        if data.scope == "following" and day > first:
            # End the old series the day before and start a new one. Later exceptions move along.
            old = {**e["repeat"], "until": (day - timedelta(days=1)).isoformat()}
            _touch(event_id, e["version"], repeat=old)
            new = create(EventIn(**{**data.model_dump(exclude={"version", "scope", "day"})}))
            db.run(
                "UPDATE event_exceptions SET event_id=? WHERE event_id=? AND day>=?",
                new["id"],
                event_id,
                day.isoformat(),
            )
            return new
        columns |= _shift(e, day, data)
        _touch(event_id, e["version"], **columns)
        return load(event_id)


def remove(event_id: str, scope: str = "all", day: date | None = None, reason: str = "") -> db.Row:
    with db.tx():
        e = load(event_id)
        first = parse_local(e["start_local"]).date()
        if not e["repeat"] or scope == "all" or (scope == "following" and (day is None or day <= first)):
            _touch(event_id, e["version"], deleted_at=clock.iso())
        elif day is None or not _is_day_of(e, day):
            raise ApiError(
                404, "not_found", "This event does not happen on that day.", "Refresh the calendar."
            )
        elif scope == "this":
            db.run(
                "INSERT OR REPLACE INTO event_exceptions VALUES(?,?,?,?,?,?,?)",
                event_id,
                day.isoformat(),
                "skipped",
                None,
                None,
                None,
                reason,
            )
            _touch(event_id, e["version"])
        else:
            _touch(
                event_id, e["version"], repeat={**e["repeat"], "until": (day - timedelta(days=1)).isoformat()}
            )
        return load(event_id)


# ---- routes ----
@router.get("/events")
def list_events(start: str = Query(), end: str = Query()) -> dict[str, Any]:
    try:
        first, last = clock.parse(start), clock.parse(end)
    except ValueError:
        raise invalid("start", "That date does not exist") from None
    if not timedelta() < last - first <= timedelta(days=400):
        raise invalid("end", "Ask for at most 400 days")
    return {"items": between(first, last), "revision": db.revision("events")}


@router.post("/events", status_code=201)
def create_event(data: EventIn) -> db.Row:
    return create(data)


@router.post("/events/understand")
def understand_phrase(data: Phrase) -> dict[str, Any]:
    zone = data.tz or user_zone()
    try:
        found = understand(data.text, to_local(clock.now(), zone))
    except NotUnderstood as e:
        raise invalid("text", str(e)) from None
    start = parse_local(found["start"])
    abbr = zone_abbr(zone, to_utc(start, zone))
    when = f"{start:%H:%M} {abbr}"
    if found["repeat"]:
        words = f"{repeat_words(found['repeat'])} at {when}, starting {day_words(start.date(), year=True)}"
    else:
        words = f"{day_words(start.date(), year=True)} at {when}"
    if found["guessed_time"]:
        words += " (no time given, 09:00 assumed)"
    return {**found, "tz": zone, "words": words}


@router.post("/events/check")
def check_event(data: EventIn, ignore: str = "") -> dict[str, Any]:
    """Before saving: what it clashes with in the next 60 days, and how it looks in the other zone."""
    e = {**data.model_dump(mode="json"), "id": None}
    start = to_utc(parse_local(data.start_local), data.tz)
    end = start + timedelta(days=60)
    mine = [] if data.all_day else occurrences(e, start - timedelta(days=1), end)
    others = (
        [o for o in between(start - timedelta(days=1), end) if o["event_id"] != ignore and not o["all_day"]]
        if mine
        else []
    )
    clashes = []
    for a in mine:
        for b in others:
            if a["start"] < b["end"] and b["start"] < a["end"]:
                clashes.append({"title": b["title"], "start": b["start"]})
    change = (
        clock_change(parse_local(data.start_local), data.tz, user_zone(), max(start, clock.now()))
        if data.repeat
        else None
    )
    moved = parse_local(data.start_local) != to_local(start, data.tz)
    return {
        "clashes": clashes[:5], "clash_count": len(clashes), "user_time": to_local(start, user_zone()).strftime(FMT), "clock_change": change,
        "skipped_hour": f"The clocks change that night, so this starts at {to_local(start, data.tz):%H:%M}." if moved else None,
    }  # fmt: skip


@router.get("/events/{event_id}")
def read_event(event_id: str) -> dict[str, Any]:
    e = load(event_id)
    change = None
    if e["repeat"]:
        change = clock_change(
            parse_local(e["start_local"]),
            e["tz"],
            user_zone(),
            max(clock.now(), to_utc(parse_local(e["start_local"]), e["tz"])),
        )
    return {
        **e,
        "repeat_words": repeat_words(e["repeat"]),
        "exceptions": list(exceptions(event_id).values()),
        "clock_change": change,
    }


@router.put("/events/{event_id}")
def edit_event(event_id: str, data: EventEdit) -> dict[str, Any]:
    return read_event(edit(event_id, data)["id"])


@router.delete("/events/{event_id}")
def delete_event(
    event_id: str,
    scope: Literal["this", "following", "all"] = "all",
    day: date | None = None,
    reason: str = "",
) -> db.Row:
    return remove(event_id, scope, day, reason)


@router.delete("/events/{event_id}/exceptions/{day}")
def undo_exception(event_id: str, day: date) -> dict[str, Any]:
    with db.tx():
        e = load(event_id)
        if not db.run(
            "DELETE FROM event_exceptions WHERE event_id=? AND day=?", event_id, day.isoformat()
        ).rowcount:
            raise not_found("exception")
        _touch(event_id, e["version"])
    return read_event(event_id)
