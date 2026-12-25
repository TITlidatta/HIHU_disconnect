"""What assistants can do. Each tool says what kind of action it is, so the rules can decide about it."""

from __future__ import annotations

import asyncio
import inspect
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote

from pydantic import BaseModel, Field

from .. import clock, extract
from ..features import calendar, files, notes, tasks
from ..timeutil import NotUnderstood, day_words, parse_local, to_local, to_utc, understand, zone_abbr
from .gateway import Ctx

Kind = Literal["read", "create", "change", "delete", "send"]


@dataclass
class Result:
    text: str  # what the model reads
    card: dict[str, Any] | None = None  # what the user sees
    undo: dict[str, Any] | None = None  # {"tool": ..., "args": ...} that takes it back


@dataclass
class Tool:
    name: str
    label: str
    kind: Kind
    area: str
    icon: str
    description: str
    args: type[BaseModel]
    run: Callable[[Any, Ctx], Result | Awaitable[Result]]
    # One line for approvals, dry runs and the audit log.
    say: Callable[[Any], str] = field(default=lambda a: "")
    # Text from outside (files, mails, web tools) may carry hidden instructions.
    outside: bool = False
    preview: Callable[[Any], str] | None = None  # a detail for the approval, such as the time
    schema: dict[str, Any] | None = None  # tools from other programs bring their own

    def spec(self) -> dict[str, Any]:
        schema = self.schema or self.args.model_json_schema()
        return {"name": self.name, "description": self.description, "input_schema": schema}

    async def call(self, args: BaseModel, ctx: Ctx) -> Result:
        out = self.run(args, ctx)
        return await out if inspect.isawaitable(out) else out


REGISTRY: dict[str, Tool] = {}


def tool(
    name: str, label: str, kind: Kind, area: str, icon: str, say: Callable[[Any], str], outside: bool = False
) -> Callable[..., Any]:
    """The function's docstring is what the model reads about the tool."""

    def add(fn: Callable[..., Any]) -> Callable[..., Any]:
        args = next(iter(inspect.get_annotations(fn, eval_str=True).values()))
        REGISTRY[name] = Tool(
            name, label, kind, area, icon, inspect.getdoc(fn) or label, args, fn, say, outside
        )
        return fn

    return add


def card(icon: str, title: str, text: str = "", link: str = "", action: str = "") -> dict[str, Any]:
    return {"icon": icon, "title": title, "text": text, "link": link, "action": action, "status": "done"}


def when(at: str | None) -> str:
    if not at:
        return "no date"
    zone = calendar.user_zone()
    local = to_local(clock.parse(at), zone)
    return f"{day_words(local.date())} {local:%H:%M} {zone_abbr(zone, clock.parse(at))}"


def moment(text: str) -> dict[str, Any]:
    """A date the model wrote: ISO local time, or words such as "next friday 5pm"."""
    zone = calendar.user_zone()
    try:
        start = parse_local(text)
        return {"start": start, "end": start + timedelta(hours=1), "repeat": None}
    except ValueError:
        pass
    try:
        got = understand(text, to_local(clock.now(), zone))
    except NotUnderstood as e:
        raise ValueError(f"{e}. Use 2026-03-05T15:00 or words like: next friday 5pm") from None
    return {**got, "start": parse_local(got["start"]), "end": parse_local(got["end"])}


# ---- tasks ----
class Find(BaseModel):
    query: str = Field("", description="Words to look for. Empty lists everything.")


class TaskNew(BaseModel):
    title: str = Field(max_length=120)
    due: str = Field(
        "", description="Local time like 2026-03-05T17:00, or words like: next friday 5pm. Empty for none."
    )
    project: str = ""
    priority: Literal["high", "medium", "low"] = "medium"
    notes: str = ""


class TaskChange(BaseModel):
    task_id: str
    title: str = Field("", description="Leave empty to keep it")
    due: str = Field("", description="New date, 'none' to remove it, or empty to keep it")
    priority: Literal["", "high", "medium", "low"] = ""
    done: bool | None = None


class TaskId(BaseModel):
    task_id: str


def _due(text: str) -> str | None:
    return clock.iso(to_utc(moment(text)["start"], calendar.user_zone())) if text and text != "none" else None


def _task_title(task_id: str) -> str:
    return tasks.get(task_id)["title"]


@tool(
    "search_tasks",
    "Search tasks",
    "read",
    "tasks",
    "list-checks",
    lambda a: f"Search tasks for “{a.query}”" if a.query else "List open tasks",
)
def search_tasks(a: Find, ctx: Ctx) -> Result:
    """Find tasks by words in the title, notes or project. Returns ids to use with other task tools."""
    found = tasks.list_tasks(
        q=a.query, status="all" if a.query else "open", project="", sort="due", page=1, size=30
    )
    lines = [
        f"- id={t['id']} | {t['title']} | {t['project'] or 'no project'} | {t['priority']} | due {when(t['due_at'])}{' | done' if t['done'] else ''}"
        for t in found["items"]
    ]
    return Result("\n".join(lines) or "No tasks found.")


@tool("create_task", "Create task", "create", "tasks", "list-checks", lambda a: f"Create task “{a.title}”")
def create_task(a: TaskNew, ctx: Ctx) -> Result:
    """Add one task to the user's list."""
    t = tasks.create(
        tasks.TaskIn(
            title=a.title, notes=a.notes, project=a.project, priority=a.priority, due_at=_due(a.due)
        ),
        ctx.assistant or "Lumi",
    )
    return Result(f"Created task id={t['id']}", card("list-checks", f"Added “{t['title']}”", f"Due {when(t['due_at'])}" if t["due_at"] else "No due date", f"/tasks/{t['id']}", "View task"),
                  {"tool": "delete_task", "args": {"task_id": t["id"]}})  # fmt: skip


@tool(
    "change_task",
    "Change task",
    "change",
    "tasks",
    "list-checks",
    lambda a: f"Change task “{_task_title(a.task_id)}”",
)
def change_task(a: TaskChange, ctx: Ctx) -> Result:
    """Change a task's title, due date or priority, or mark it done."""
    before = tasks.get(a.task_id)
    values: dict[str, Any] = {k: v for k, v in (("title", a.title), ("priority", a.priority)) if v}
    if a.due:
        values["due_at"] = _due(a.due)
    if a.done is not None:
        values["done"] = a.done
    t = tasks.change(a.task_id, None, **values)
    if a.done:
        what = "Marked as done"
    elif a.due:
        what = f"Due {when(before['due_at'])} → {when(t['due_at'])}"
    else:
        what = ", ".join(values) + " changed"
    back = {"task_id": a.task_id, "title": before["title"], "priority": before["priority"], "done": before["done"],
            "due": to_local(clock.parse(before["due_at"]), calendar.user_zone()).strftime("%Y-%m-%dT%H:%M") if before["due_at"] else "none"}  # fmt: skip
    return Result(
        "Changed.",
        card("list-checks", f"Changed “{t['title']}”", what, f"/tasks/{t['id']}", "View task"),
        {"tool": "change_task", "args": back},
    )


@tool(
    "delete_task",
    "Delete task",
    "delete",
    "tasks",
    "trash-2",
    lambda a: f"Delete task “{_task_title(a.task_id)}”",
)
def delete_task(a: TaskId, ctx: Ctx) -> Result:
    """Move a task to Trash."""
    t = tasks.delete_task(a.task_id)
    return Result(
        "Moved to Trash.",
        card("trash-2", f"Deleted “{t['title']}”", "It is in Trash", "/notes?view=trash", "Open Trash"),
        {"tool": "restore", "args": {"kind": "task", "id": t["id"]}},
    )


# ---- notes ----
class NoteNew(BaseModel):
    title: str
    body: str = Field(description="Markdown")
    project: str = ""


class NoteId(BaseModel):
    note_id: str


class NoteChange(BaseModel):
    note_id: str
    body: str = Field(description="The full new text in Markdown")


def _note_title(note_id: str) -> str:
    return notes.get(note_id)["title"]


@tool(
    "search_notes", "Search notes", "read", "notes", "sticky-note", lambda a: f"Search notes for “{a.query}”"
)
def search_notes(a: Find, ctx: Ctx) -> Result:
    """Find notes by words. Returns ids and a short piece of each note."""
    found = notes.list_notes(q=a.query, view="all", page=1, size=12)["items"]
    return Result(
        "\n".join(f"- id={n['id']} | {n['title']} | {n['snippet']}" for n in found)
        .replace("\u0001", "")
        .replace("\u0002", "")
        or "No notes found."
    )


@tool(
    "read_note",
    "Read note",
    "read",
    "notes",
    "sticky-note",
    lambda a: f"Read note “{_note_title(a.note_id)}”",
)
def read_note(a: NoteId, ctx: Ctx) -> Result:
    """Read the full text of one note."""
    n = notes.get(a.note_id)
    return Result(f"# {n['title']}\n\n{n['body'][:30000]}")


@tool("create_note", "Create note", "create", "notes", "sticky-note", lambda a: f"Create note “{a.title}”")
def create_note(a: NoteNew, ctx: Ctx) -> Result:
    """Write a new note."""
    n = notes.create(notes.NoteIn(title=a.title, body=a.body, project=a.project), ctx.assistant or "Lumi")
    return Result(f"Created note id={n['id']}", card("sticky-note", f"Wrote “{n['title']}”", f"{len(n['body'].split())} words", f"/notes/{n['id']}", "Open note"),
                  {"tool": "delete_note", "args": {"note_id": n["id"]}})  # fmt: skip


@tool(
    "change_note",
    "Change note",
    "change",
    "notes",
    "sticky-note",
    lambda a: f"Change note “{_note_title(a.note_id)}”",
)
def change_note(a: NoteChange, ctx: Ctx) -> Result:
    """Replace the text of a note. The old text stays in its history."""
    n = notes.get(a.note_id)
    saved = notes.save(
        a.note_id, n["version"], author=ctx.assistant or "Lumi", reason="changed by an assistant", body=a.body
    )
    return Result("Saved.", card("sticky-note", f"Changed “{n['title']}”", f"Version {saved['version']}", f"/notes/{n['id']}/history", "See what changed"),
                  {"tool": "change_note", "args": {"note_id": a.note_id, "body": n["body"]}})  # fmt: skip


@tool(
    "delete_note",
    "Delete note",
    "delete",
    "notes",
    "trash-2",
    lambda a: f"Delete note “{_note_title(a.note_id)}”",
)
def delete_note(a: NoteId, ctx: Ctx) -> Result:
    """Move a note to Trash."""
    n = notes.delete_note(a.note_id)
    return Result(
        "Moved to Trash.",
        card("trash-2", f"Deleted “{n['title']}”", "It is in Trash", "/notes?view=trash", "Open Trash"),
        {"tool": "restore", "args": {"kind": "note", "id": n["id"]}},
    )


# ---- calendar ----
class Range(BaseModel):
    start: str = Field("", description="First day, like 2026-03-02. Empty means today.")
    days: int = Field(7, ge=1, le=60)


class EventNew(BaseModel):
    title: str
    start: str = Field(description="Local time like 2026-03-05T15:00, or words like: every wednesday 3pm")
    minutes: int = Field(0, ge=0, le=10080, description="Length. 0 means one hour, or as said in the words.")
    location: str = ""
    project: str = ""


class EventMove(BaseModel):
    event_id: str
    day: str = Field(description="The day= value from list_events")
    start: str = Field(description="New start: local time like 2026-03-05T15:00, or words")


class EventId(BaseModel):
    event_id: str
    day: str = Field(
        "", description="The day= value from list_events. For a repeating event only this day is removed."
    )


def _event_title(event_id: str) -> str:
    return calendar.load(event_id)["title"]


def _event_link(event_id: str, day: str) -> str:
    return f"/calendar/week?d={day}&e={event_id}%7C{day}"


@tool(
    "list_events",
    "Look at the calendar",
    "read",
    "calendar",
    "calendar",
    lambda a: f"List {a.days} days of the calendar",
)
def list_events(a: Range, ctx: Ctx) -> Result:
    """List calendar events in a range of days, with clashes."""
    zone = calendar.user_zone()
    first = (
        parse_local(a.start[:10] + "T00:00")
        if a.start
        else to_local(clock.now(), zone).replace(hour=0, minute=0, second=0, microsecond=0)
    )
    start = to_utc(first, zone)
    items = calendar.between(start, start + timedelta(days=a.days))
    return Result("\n".join(
        f"- event_id={e['event_id']} day={e['day']} | {e['title']} | {'all day ' + e['start_local'][:10] if e['all_day'] else when(e['start']) + ' to ' + when(e['end'])}"
        + (f" | clashes with {', '.join(e['clashes'])}" if e["clashes"] else "") for e in items
    ) or "No events in that time.")  # fmt: skip


@tool(
    "create_event",
    "Create event",
    "create",
    "calendar",
    "calendar-plus",
    lambda a: f"Create event “{a.title}” ({a.start})",
)
def create_event(a: EventNew, ctx: Ctx) -> Result:
    """Put an event in the calendar, one time or repeating."""
    m = moment(a.start)
    end = m["start"] + timedelta(minutes=a.minutes) if a.minutes else m["end"]
    e = calendar.create(calendar.EventIn(title=a.title, start_local=m["start"].isoformat()[:16], end_local=end.isoformat()[:16], tz=calendar.user_zone(),
                                         repeat=m["repeat"], location=a.location, project=a.project))  # fmt: skip
    day = e["start_local"][:10]
    at = when(clock.iso(to_utc(m["start"], e["tz"])))
    return Result(f"Created event_id={e['id']} day={day}", card("calendar-plus", f"Added “{e['title']}”", at + (" · repeats" if e["repeat"] else ""), _event_link(e["id"], day), "View event"),
                  {"tool": "delete_event", "args": {"event_id": e["id"]}})  # fmt: skip


@tool(
    "move_event",
    "Move event",
    "change",
    "calendar",
    "calendar-clock",
    lambda a: f"Move “{_event_title(a.event_id)}” to {a.start}",
)
def move_event(a: EventMove, ctx: Ctx) -> Result:
    """Move one event to another time. For a repeating event only that day moves."""
    e = calendar.load(a.event_id)
    day = parse_local(a.day + "T00:00").date()
    around = to_utc(parse_local(a.day + "T00:00"), "UTC")
    near = calendar.occurrences(e, around - timedelta(days=60), around + timedelta(days=60))
    now = next((o for o in near if o["day"] == a.day), None)
    if now is None:
        raise ValueError("That event does not happen on that day")
    # The new time is meant in the user's zone; the event keeps its own.
    start = to_local(to_utc(moment(a.start)["start"], calendar.user_zone()), e["tz"])
    length = clock.parse(now["end"]) - clock.parse(now["start"])
    end = to_local(to_utc(start, e["tz"]) + length, e["end_tz"])
    fields = {k: e[k] for k in ("tz", "end_tz", "all_day", "repeat", "project", "location", "people")}
    calendar.edit(
        a.event_id,
        calendar.EventEdit(
            **fields,
            title=now["title"],
            start_local=start.isoformat()[:16],
            end_local=end.isoformat()[:16],
            version=e["version"],
            scope="this",
            day=day,
        ),
    )
    new_at, new_day = (
        when(clock.iso(to_utc(start, e["tz"]))),
        a.day if e["repeat"] else start.date().isoformat(),
    )
    old_local = to_local(clock.parse(now["start"]), calendar.user_zone()).isoformat()[:16]
    return Result("Moved.", card("calendar-clock", f"Moved “{now['title']}”", f"{when(now['start']).rsplit(' ', 1)[0]} → {new_at}", _event_link(a.event_id, new_day), "View event"),
                  {"tool": "move_event", "args": {"event_id": a.event_id, "day": new_day, "start": old_local}})  # fmt: skip


@tool(
    "delete_event",
    "Delete event",
    "delete",
    "calendar",
    "trash-2",
    lambda a: f"Delete event “{_event_title(a.event_id)}”",
)
def delete_event(a: EventId, ctx: Ctx) -> Result:
    """Remove an event, or one day of a repeating event."""
    e = calendar.load(a.event_id)
    if e["repeat"] and a.day:
        calendar.remove(a.event_id, "this", parse_local(a.day + "T00:00").date(), "removed by an assistant")
        return Result(
            "That day is skipped.",
            card("calendar-clock", f"Skipped “{e['title']}”", a.day, "/calendar", "Open calendar"),
            {"tool": "restore", "args": {"kind": "day", "id": f"{a.event_id}|{a.day}"}},
        )
    calendar.remove(a.event_id)
    return Result(
        "Moved to Trash.",
        card("trash-2", f"Deleted “{e['title']}”", "It is in Trash", "/notes?view=trash", "Open Trash"),
        {"tool": "restore", "args": {"kind": "event", "id": a.event_id}},
    )


# ---- files ----
class PathArg(BaseModel):
    path: str = Field(description="Full path inside an allowed folder. Empty lists the allowed folders.")


class FileWrite(BaseModel):
    path: str = Field(description="Full path of a .txt, .md or .csv file inside a folder with write access")
    text: str


@tool(
    "list_files",
    "List files",
    "read",
    "files",
    "folder-open",
    lambda a: f"List {a.path or 'allowed folders'}",
)
def list_files(a: PathArg, ctx: Ctx) -> Result:
    """List the files in an allowed folder."""
    if not a.path:
        return Result(
            "\n".join(
                f"{f['path']} ({'read and write' if f['mode'] == 'rw' else 'read only'})"
                for f in files.folders()
            )
            or "No folder is allowed."
        )
    files.allowed(a.path, who=ctx.assistant or "Lumi")
    return Result(
        "\n".join(
            f"{i['path']}{' (folder)' if i['is_dir'] else ''}" for i in files.browse(a.path)["items"][:200]
        )
        or "Empty folder."
    )


@tool("read_file", "Read file", "read", "files", "file-text", lambda a: f"Read {a.path}", outside=True)
async def read_file(a: PathArg, ctx: Ctx) -> Result:
    """Read the text of a document in an allowed folder (txt, md, csv, pdf, docx, xlsx, html, eml)."""
    path = files.allowed(a.path, who=ctx.assistant or "Lumi")
    if not path.is_file():
        raise ValueError("That file does not exist")
    extract.check_name(path.name)
    return Result(await asyncio.to_thread(extract.text, path, 60_000))


@tool("write_file", "Write file", "change", "files", "file-text", lambda a: f"Write {a.path}")
def write_file(a: FileWrite, ctx: Ctx) -> Result:
    """Create or replace a text file in a folder with write access."""
    path = files.allowed(a.path, who=ctx.assistant or "Lumi", write=True)
    if path.suffix.lower() not in (".txt", ".md", ".csv"):
        raise ValueError("Only .txt, .md and .csv files can be written")
    old = path.read_text("utf-8") if path.exists() else None
    path.write_text(a.text, "utf-8")
    undo = (
        {"tool": "write_file", "args": {"path": a.path, "text": old}}
        if old is not None
        else {"tool": "remove_file", "args": {"path": a.path}}
    )
    return Result(
        "Saved.",
        card(
            "file-text",
            f"{'Changed' if old is not None else 'Wrote'} {path.name}",
            str(path.parent),
            f"/files?path={quote(str(path.parent))}",
            "Open folder",
        ),
        undo,
    )


# ---- only used to take something back, never offered to a model ----
class Back(BaseModel):
    kind: str
    id: str


def _restore(a: Back, ctx: Ctx) -> Result:
    if a.kind == "day":
        event_id, day = a.id.split("|")
        calendar.undo_exception(event_id, parse_local(day + "T00:00").date())
    else:
        notes.restore_any(a.kind, a.id)
    return Result("Restored.")


def _remove_file(a: PathArg, ctx: Ctx) -> Result:
    Path(files.allowed(a.path, who="Lumi", write=True)).unlink(missing_ok=True)
    return Result("Removed.")


UNDO_ONLY = {
    "restore": Tool(
        "restore", "Restore", "change", "undo", "undo-2", "", Back, _restore, lambda a: f"Restore {a.kind}"
    ),
    "remove_file": Tool(
        "remove_file",
        "Remove file",
        "delete",
        "undo",
        "undo-2",
        "",
        PathArg,
        _remove_file,
        lambda a: f"Remove {a.path}",
    ),
}


class Free(BaseModel):
    """Input for a tool from another program. It is checked against that tool's own schema."""

    model_config = {"extra": "allow"}


def fit(schema: dict[str, Any], args: BaseModel) -> dict[str, Any]:
    import jsonschema

    values = args.model_dump()
    try:
        jsonschema.validate(values, schema)
    except jsonschema.ValidationError as e:
        raise ValueError(f"The input is not valid: {e.message[:300]}") from None
    except jsonschema.SchemaError:
        raise ValueError("The tool describes its input in a way that is not valid") from None
    return values


# Features add tools that depend on what the user set up (plug-ins, outside servers).
extra: list[Callable[[], dict[str, Tool]]] = []


def available() -> dict[str, Tool]:
    out = dict(REGISTRY)
    for more in extra:
        out.update(more())
    return out
