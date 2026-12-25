"""Local time, repeats, and dates written in words. Every rule about time lives here."""

from __future__ import annotations

import calendar as cal
import re
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

FMT = "%Y-%m-%dT%H:%M"
DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]  # fmt: skip


def parse_local(text: str) -> datetime:
    return datetime.strptime(text[:16], FMT)


def to_utc(local: datetime, zone: str) -> datetime:
    """A time skipped by a clock change moves forward; a repeated time is the first one."""
    return local.replace(tzinfo=ZoneInfo(zone), fold=0).astimezone(UTC)


def to_local(at: datetime, zone: str) -> datetime:
    return at.astimezone(ZoneInfo(zone)).replace(tzinfo=None)


def add_months(day: date, n: int) -> date | None:
    """None when that month has no such day (31 April), so monthly repeats skip it."""
    y, m = divmod(day.year * 12 + day.month - 1 + n, 12)
    return date(y, m + 1, day.day) if day.day <= cal.monthrange(y, m + 1)[1] else None


def repeat_days(start: date, repeat: dict[str, Any] | None, first: date, last: date) -> Iterator[date]:
    """The days a series falls on between first and last. Works on dates only, so clock changes cannot shift it."""
    if not repeat:
        if first <= start <= last:
            yield start
        return
    if repeat.get("until"):
        last = min(last, date.fromisoformat(repeat["until"]))
    step, freq = max(1, int(repeat.get("interval", 1))), repeat["freq"]
    if freq == "daily":
        n = max(0, -(-(first - start).days // step))
        while (day := start + timedelta(days=n * step)) <= last:
            yield day
            n += 1
    elif freq == "weekly":
        week0 = start - timedelta(days=start.weekday())
        on = sorted({DAYS.index(d) for d in repeat.get("days") or [DAYS[start.weekday()]]})
        n = max(0, (first - week0).days // 7 // step)
        while (week := week0 + timedelta(weeks=n * step)) <= last:
            for d in on:
                if max(start, first) <= (day := week + timedelta(days=d)) <= last:
                    yield day
            n += 1
    elif freq in ("monthly", "yearly"):
        step *= 12 if freq == "yearly" else 1
        n = max(0, ((first.year - start.year) * 12 + first.month - start.month) // step - 1)
        while (start.year * 12 + start.month + n * step) <= last.year * 12 + last.month:
            day = add_months(start, n * step)
            if day and first <= day <= last:
                yield day
            n += 1


def day_words(day: date, *, year: bool = False) -> str:
    return f"{day:%a} {day.day} {day:%b}" + (f" {day.year}" if year else "")


def repeat_words(repeat: dict[str, Any] | None) -> str:
    if not repeat:
        return ""
    n, freq = int(repeat.get("interval", 1)), repeat["freq"]
    unit = {"daily": "day", "weekly": "week", "monthly": "month", "yearly": "year"}[freq]
    text = f"every {unit}" if n == 1 else f"every {n} {unit}s"
    if freq == "weekly" and repeat.get("days"):
        names = [d.capitalize() for d in repeat["days"]]
        if len(names) == 5 and "Saturday" not in names and "Sunday" not in names:
            names = ["weekday"]
        joined = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
        text = f"every {joined}" if n == 1 else f"{text} on {joined}"
    return text + (
        f" until {day_words(date.fromisoformat(repeat['until']), year=True)}" if repeat.get("until") else ""
    )


def zone_abbr(zone: str, at: datetime) -> str:
    name = at.astimezone(ZoneInfo(zone)).strftime("%Z")
    return f"UTC{name[:3]}{':' + name[3:] if len(name) > 3 else ''}" if name[:1] in "+-" else name


REGIONS = {"Asia/Kolkata": "India", "America": "America", "Europe": "Europe", "Australia": "Australia"}


def region(zone: str) -> str:
    return REGIONS.get(zone) or REGIONS.get(zone.split("/")[0]) or zone.split("/")[-1].replace("_", " ")


def clock_change(local_start: datetime, zone: str, user_zone: str, after: datetime) -> dict[str, str] | None:
    """The next time a repeating event moves on the user's clock because one side changes its clocks."""
    if zone == user_zone:
        return None

    def gap(day: datetime) -> timedelta:
        return (day.astimezone(ZoneInfo(user_zone)).utcoffset() or timedelta()) - (
            day.astimezone(ZoneInfo(zone)).utcoffset() or timedelta()
        )

    now = gap(after)
    for n in range(1, 200):
        day = after + timedelta(days=n)
        if gap(day) == now:
            continue
        own = day.astimezone(ZoneInfo(zone)).utcoffset() != after.astimezone(ZoneInfo(zone)).utcoffset()
        mover, other = (zone, user_zone) if own else (user_zone, zone)
        changed = day.astimezone(ZoneInfo(mover)).date()
        moved = to_local(
            to_utc(datetime.combine(changed + timedelta(days=1), local_start.time()), zone), user_zone
        )
        return {
            "date": changed.isoformat(), "time": moved.strftime("%H:%M"),
            "text": f"After {changed.day} {changed:%B} this meeting is at {moved:%H:%M} {zone_abbr(user_zone, day)}, "
            f"because {region(mover)} moves its clocks and {region(other)} does not.",
        }  # fmt: skip
    return None


# ---- dates in words ----
WEEKDAY = r"mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?"
MONTH = r"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"  # fmt: skip
TIME = r"(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?"


class NotUnderstood(ValueError):
    pass


def _clock(hour: str, minute: str | None, half: str | None) -> tuple[int, int]:
    h, m = int(hour), int(minute or 0)
    if half and not 1 <= h <= 12 or h > 23 or m > 59:
        raise NotUnderstood("That time does not exist")
    if half:
        h = h % 12 + (12 if half == "pm" else 0)
    return h, m


def understand(phrase: str, now: datetime) -> dict[str, Any]:
    """Turn "every wednesday 3pm" or "next friday 5pm for 2 hours" into a start, an end and a repeat.

    `now` is local time without a zone. The answer is local too."""
    text = " " + re.sub(r"\s+", " ", phrase.lower().replace(",", " ")).strip() + " "
    if not text.strip():
        raise NotUnderstood("Type a day and a time")
    today, day, repeat = now.date(), None, None
    start_t: tuple[int, int] | None = None
    end_t: tuple[int, int] | None = None
    length: timedelta | None = None

    def take(pattern: str) -> re.Match[str] | None:
        nonlocal text
        m = re.search(rf"(?<![\w:.]){pattern}(?![\w:])", text)
        if m:
            text = text[: m.start()] + " " + text[m.end() :]
        return m

    if m := take(r"for (?:(\d+(?:\.\d+)?)|an?|half an) ?(hours?|hrs?|h|minutes?|mins?|m)"):
        size = float(m[1]) if m[1] else 0.5 if "half" in m[0] else 1.0
        length = timedelta(hours=size) if m[2][0] == "h" else timedelta(minutes=size)
    if m := take(r"in (\d+|an?) (minutes?|mins?|hours?|days?|weeks?|months?)"):
        n = 1 if m[1] in ("a", "an") else int(m[1])
        unit = m[2][:2]
        if unit in ("mi", "ho"):
            at = now + (timedelta(minutes=n) if unit == "mi" else timedelta(hours=n))
            day, start_t = at.date(), (at.hour, at.minute)
        elif unit == "mo":
            day = add_months(today, n) or add_months(today.replace(day=1), n)
        else:
            day = today + timedelta(days=n * (7 if unit == "we" else 1))
    if m := take(r"(?:on )?(\d{4})-(\d{2})-(\d{2})"):
        day = _day(int(m[1]), int(m[2]), int(m[3]))
    until = None
    if m := take(rf"until (\d{{1,2}})(?:st|nd|rd|th)? ({MONTH})(?: (\d{{4}}))?"):
        until = _future(int(m[1]), m[2], m[3], today)
    if m := take(
        r"(?:every|each) (?:(\d+|other|second) )?(day|week|month|year|weekday)s?|(daily|weekly|monthly|yearly)"
    ):
        n = {None: 1, "other": 2, "second": 2}.get(m[1]) or int(m[1])
        if m[2] == "weekday":
            repeat = {"freq": "weekly", "interval": 1, "days": DAYS[:5]}
        else:
            freq = m[3] or {"day": "daily"}.get(m[2], f"{m[2]}ly")
            repeat = {"freq": freq, "interval": n}
        if (
            d := take(rf"on ({WEEKDAY})(?:s)?")
            if repeat["freq"] == "weekly" and "days" not in repeat
            else None
        ):
            repeat["days"] = [_weekday(d[1])]
    elif m := take(
        rf"(?:every|each) (?:(other|second) )?((?:{WEEKDAY})s?(?:(?: and | & | )(?:{WEEKDAY})s?)*)"
    ):
        found = sorted({_weekday(w) for w in re.findall(rf"\b(?:{WEEKDAY})", m[2])}, key=DAYS.index)
        repeat = {"freq": "weekly", "interval": 2 if m[1] else 1, "days": found}
    if m := take(rf"(?:on )?(?:the )?(\d{{1,2}})(?:st|nd|rd|th)?(?: of)? ({MONTH})(?: (\d{{4}}))?"):
        day = _future(int(m[1]), m[2], m[3], today)
    elif m := take(rf"(?:on )?({MONTH}) (\d{{1,2}})(?:st|nd|rd|th)?(?: (\d{{4}}))?(?! ?(?:am|pm))"):
        day = _future(int(m[2]), m[1], m[3], today)
    elif m := take(r"(?:on )?the (\d{1,2})(?:st|nd|rd|th)"):
        day = _day(today.year, today.month, int(m[1]))
        if day < today:
            day = add_months(day, 1) or day
    if take(r"day after tomorrow"):
        day = today + timedelta(days=2)
    elif take(r"tomorrow|tmrw"):
        day = today + timedelta(days=1)
    elif m := take(r"today|tonight|this (morning|afternoon|evening)"):
        day = today
        start_t = {"morning": (9, 0), "afternoon": (14, 0), "evening": (18, 0)}.get(m[1] or "", (20, 0) if "night" in m[0] else None)  # fmt: skip
    if take(r"next week") and day is None:
        day = today + timedelta(days=7)
    if day is None and (m := take(rf"(?:(next|this|on|coming) )?({WEEKDAY})")):
        ahead = (DAYS.index(_weekday(m[2])) - today.weekday()) % 7
        # "next Friday" is the Friday of next week, or the coming one when it is already in next week.
        if m[1] == "next":
            ahead = ahead + 7 if ahead and today.weekday() + ahead <= 6 else ahead or 7
        day = today + timedelta(days=ahead)
    if m := take(rf"(?:from |at )?{TIME} ?(?:-|–|to|until) ?{TIME}"):
        first_half = m[3] or (m[6] if m[6] and int(m[1]) <= int(m[4]) else None)
        start_t, end_t = _clock(m[1], m[2], first_half), _clock(m[4], m[5], m[6])
    elif take(r"(?:at )?noon|midday"):
        start_t = (12, 0)
    elif take(r"(?:at )?midnight"):
        start_t = (0, 0)
    elif (
        m := take(rf"at {TIME}") or take(r"(\d{1,2})[:.](\d{2})\s*(am|pm)?") or take(r"(\d{1,2})()\s*(am|pm)")
    ):
        start_t = _clock(m[1], m[2], m[3])
    elif m := take(r"(?:in the )?(morning|afternoon|evening)"):
        start_t = {"morning": (9, 0), "afternoon": (14, 0), "evening": (18, 0)}[m[1]]
    rest = re.sub(r"\b(on|at|the|from|starting|this|of|and)\b", " ", text).strip()
    if rest:
        raise NotUnderstood(f"I did not understand “{rest}”")
    if day is None and start_t is None and repeat is None:
        raise NotUnderstood("Type a day and a time, for example next friday 5pm")
    h, m_ = start_t or (9, 0)
    if day is None:
        day = today
        if repeat and repeat.get("days"):
            while DAYS[day.weekday()] not in repeat["days"]:
                day += timedelta(days=1)
        if datetime(day.year, day.month, day.day, h, m_) < now:
            day = next(iter(repeat_days(day, repeat, day + timedelta(days=1), day + timedelta(days=800))), None) if repeat else day + timedelta(days=1)  # fmt: skip
    elif repeat and repeat["freq"] == "weekly":
        repeat.setdefault("days", [DAYS[day.weekday()]])
    if repeat and repeat["freq"] == "weekly":
        repeat.setdefault("days", [DAYS[day.weekday()]])
    if repeat and until:
        repeat["until"] = until.isoformat()
    start = datetime(day.year, day.month, day.day, h, m_)
    end = start + (length or timedelta(hours=1))
    if end_t:
        end = datetime(day.year, day.month, day.day, *end_t)
        if end <= start:
            end += timedelta(days=1)
    return {
        "start": start.strftime(FMT),
        "end": end.strftime(FMT),
        "repeat": repeat,
        "guessed_time": start_t is None,
    }


def _weekday(word: str) -> str:
    return next(d for d in DAYS if d.startswith(word[:3]))


def _day(y: int, m: int, d: int) -> date:
    try:
        return date(y, m, d)
    except ValueError:
        raise NotUnderstood("That date does not exist") from None


def _future(d: int, month: str, year: str | None, today: date) -> date:
    m = next(i for i, name in enumerate(MONTHS, 1) if name.startswith(month[:3]))
    if year:
        return _day(int(year), m, d)
    if (m, d) == (2, 29):
        year = str(next(y for y in range(today.year, today.year + 9) if cal.isleap(y)))
        return _day(int(year), m, d)
    found = _day(today.year, m, d)
    return found if found >= today else _day(today.year + 1, m, d)
