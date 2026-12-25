"""Things meant for other people. Lumi has no mail account: an approved email or invite becomes a file in the outbox,
which the user opens with their own mail program."""

from __future__ import annotations

import re
from email.message import EmailMessage
from email.utils import format_datetime
from pathlib import Path

from pydantic import BaseModel, Field

from .. import clock, config, db
from ..ai import tools
from ..ai.gateway import Ctx
from ..timeutil import parse_local
from . import approvals, calendar


class Mail(BaseModel):
    to: list[str] = Field(min_length=1, max_length=50, description="Addresses or names")
    subject: str = Field(max_length=300)
    body: str = Field(max_length=20_000, description="Plain text")


class Invite(BaseModel):
    event_id: str
    day: str = Field(description="The day= value from list_events")
    people: list[str] = Field(min_length=1, max_length=50, description="Addresses or names")


def _free(name: str) -> Path:
    base = re.sub(r"[^\w -]+", "", name).strip()[:60] or "message"
    folder = approvals.outbox()
    return next(
        p for n in range(1, 10_000) if not (p := folder / f"{base}{f' ({n})' if n > 1 else ''}.eml").exists()
    )


def _address(person: str) -> str:
    """A known name gets its address. A name without one stays a name, for the user to complete."""
    person = " ".join(person.split())
    row = db.one("SELECT email FROM people WHERE name=?", person)
    return row["email"] if row and row["email"] else person


def _message(to: list[str], subject: str, body: str) -> EmailMessage:
    m = EmailMessage()
    known = [_address(p) for p in to]
    m["To"] = (
        ", ".join(a for a in known if "@" in a and not re.search(r"[\s,;<>]", a))
        or "undisclosed-recipients:;"
    )
    m["Subject"] = " ".join(subject.split())
    m["Date"] = format_datetime(clock.now())
    m["X-Unsent"] = "1"  # mail programs open it as a draft that is ready to send
    if missing := [a for a in known if "@" not in a]:
        body = f"(Add the address of: {', '.join(missing)})\n\n{body}"
    m.set_content(body)
    return m


def _people(n: int) -> str:
    return "1 person" if n == 1 else f"{n} people"


def _done(path: Path, title: str) -> tools.Result:
    card = tools.card(
        "send",
        title,
        f"Ready in the outbox as {path.name}. Open it with your mail program to send it.",
        "/approvals",
        "Open outbox",
    )
    text = "The message is a file in the outbox now. It has not left the computer: the user opens it with their mail program and sends it."
    return tools.Result(text, card, {"tool": "remove_outbox", "args": {"path": path.name}})


@tools.tool(
    "send_email",
    "Send email",
    "send",
    "email",
    "send",
    lambda a: f"Send “{a.subject}” to {_people(len(a.to))}",
)
def send_email(a: Mail, ctx: Ctx) -> tools.Result:
    """Prepare a finished email for sending. After the user agrees it lies in the outbox, ready for their mail program."""
    path = _free(a.subject)
    path.write_bytes(bytes(_message(a.to, a.subject, a.body)))
    return _done(path, f"Prepared “{a.subject}”")


def _when(a: Invite) -> str:
    e = calendar.load(a.event_id)
    o = next(
        (o for o in calendar.between(*_window(a.day)) if o["event_id"] == a.event_id and o["day"] == a.day),
        None,
    )
    return tools.when(o["start"]) if o else e["title"]


def _window(day: str) -> tuple[clock.datetime, clock.datetime]:
    start = parse_local(day + "T00:00").replace(tzinfo=clock.UTC)
    return start - clock.timedelta(days=2), start + clock.timedelta(days=3)


def _ics(text: str) -> str:
    return text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


@tools.tool(
    "send_invites",
    "Send invites",
    "send",
    "calendar",
    "send",
    lambda a: (
        f"Send {len(a.people)} calendar {'invite' if len(a.people) == 1 else 'invites'} for “{calendar.load(a.event_id)['title']}”"
    ),
)
def send_invites(a: Invite, ctx: Ctx) -> tools.Result:
    """Prepare calendar invites for one event. After the user agrees they lie in the outbox, ready for their mail program."""
    found = next(
        (o for o in calendar.between(*_window(a.day)) if o["event_id"] == a.event_id and o["day"] == a.day),
        None,
    )
    if not found:
        raise ValueError("That event does not happen on that day")

    def stamp(at: str) -> str:
        return clock.parse(at).strftime("%Y%m%dT%H%M%SZ")

    guests = [f"ATTENDEE;RSVP=TRUE:mailto:{x}" for p in a.people if "@" in (x := _address(p))]
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Lumi//EN", "METHOD:REQUEST", "BEGIN:VEVENT", f"UID:{a.event_id}-{a.day}@lumi.local", f"DTSTAMP:{stamp(clock.iso())}",
             f"DTSTART:{stamp(found['start'])}", f"DTEND:{stamp(found['end'])}", f"SUMMARY:{_ics(found['title'])}", f"LOCATION:{_ics(found['location'])}", *guests, "END:VEVENT", "END:VCALENDAR", ""]  # fmt: skip
    m = _message(
        a.people,
        f"Invitation: {found['title']}",
        f"{found['title']}\n{tools.when(found['start'])}\n\n{config.current.get('user_name')}",
    )
    m.add_attachment("\r\n".join(lines).encode(), maintype="text", subtype="calendar", filename="invite.ics")
    path = _free(f"Invitation {found['title']}")
    path.write_bytes(bytes(m))
    return _done(
        path,
        f"Prepared {len(a.people)} {'invite' if len(a.people) == 1 else 'invites'} for “{found['title']}”",
    )


tools.REGISTRY["send_invites"].preview = _when


def _remove(a: tools.PathArg, ctx: Ctx) -> tools.Result:
    (approvals.outbox() / Path(a.path).name).unlink(missing_ok=True)
    return tools.Result("Removed from the outbox.")


tools.UNDO_ONLY["remove_outbox"] = tools.Tool(
    "remove_outbox",
    "Remove from the outbox",
    "delete",
    "undo",
    "trash-2",
    "",
    tools.PathArg,
    _remove,
    lambda a: f"Remove {a.path} from the outbox",
)
