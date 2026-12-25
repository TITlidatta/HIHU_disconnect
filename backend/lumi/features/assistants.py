"""The assistants: who they are and what they may use."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import clock, db
from ..errors import ApiError, conflict, invalid, not_found
from . import audit

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS assistants(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL, description TEXT NOT NULL, instructions TEXT NOT NULL,
  tools TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', builtin INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
"""
READ = ["search_tasks", "search_notes", "read_note", "list_events", "search_documents", "search_memory"]
BUILTIN = [
    ("general", "General assistant", "message-square", "Questions, writing and thinking. It can look things up but changes nothing.",
     "Answer questions, explain and write. You can read the user's data but not change it. If the user wants a change, say which assistant does it.",
     [*READ, "list_files", "read_file"]),
    ("personal", "Personal assistant", "user", "Works across tasks, notes, calendar and files.",
     "Help with everything in the user's day. Combine tasks, notes, calendar and files, and make the changes they ask for.",
     [*READ, "create_task", "change_task", "delete_task", "create_note", "change_note", "delete_note", "create_event", "move_event",
      "delete_event", "list_files", "read_file", "write_file", "remember", "draft_email", "send_email", "send_invites"]),
    ("calendar", "Calendar assistant", "calendar", "Finds time, moves meetings and spots clashes.",
     "Look after the calendar. Always check for clashes before you create or move an event, and mention them.",
     ["list_events", "create_event", "move_event", "delete_event", "send_invites", "search_tasks", "search_memory", "remember"]),
    ("tasks", "Task assistant", "list-checks", "Turns plans into tasks and keeps the list tidy.",
     "Look after the task list. Write short titles that start with a verb. Search first, so the same task is not added twice.",
     ["search_tasks", "create_task", "change_task", "delete_task", "search_notes", "read_note", "list_events", "search_memory", "remember"]),
]  # fmt: skip


def setup() -> None:
    for a_id, name, icon, about, instructions, tools in BUILTIN:
        db.run(
            "INSERT INTO assistants(id,name,icon,description,instructions,tools,builtin,created_at) VALUES(?,?,?,?,?,?,1,?) "
            "ON CONFLICT(id) DO NOTHING", a_id, name, icon, about, instructions, json.dumps(tools), clock.iso(),
        )  # fmt: skip


WORDS = {"create": "Changes", "change": "Changes", "delete": "Deletes", "send": "Sends"}


def tools_of(a: db.Row) -> list[str]:
    """The personal assistant works across everything, so it also gets the plug-ins and outside tools that are on."""
    from ..ai import tools

    more = [n for n in tools.available() if n not in tools.REGISTRY] if a["id"] == "personal" else []
    return [*a["tools"], *more]


def permissions(names: list[str]) -> list[str]:
    from ..ai import tools

    have, out = tools.available(), {}
    for n in names:
        if (t := have.get(n)) and t.kind != "read":
            out.setdefault(WORDS[t.kind], set()).add(t.area)
    return [f"{word}: {', '.join(sorted(areas))}" for word, areas in out.items()] or ["Read only"]


def public(r: db.Row) -> db.Row:
    a = {**r, "tools": json.loads(r["tools"]), "builtin": bool(r["builtin"]), "enabled": bool(r["enabled"])}
    return {**a, "permissions": permissions(a["tools"])}


def load(assistant_id: str) -> db.Row:
    row = db.one("SELECT * FROM assistants WHERE id=?", assistant_id)
    if not row:
        raise not_found("assistant")
    return public(row)


def usable(assistant_id: str) -> db.Row:
    a = load(assistant_id)
    if not a["enabled"]:
        raise ApiError(
            409, "off", f"{a['name']} is switched off.", "Switch it on under Assistants, or pick another one."
        )
    return a


@router.get("/assistants")
def list_assistants() -> dict[str, Any]:
    return {"items": [public(r) for r in db.rows("SELECT * FROM assistants ORDER BY builtin DESC, rowid")]}


@router.get("/assistants/tools")
def list_tools() -> dict[str, Any]:
    """Everything an assistant can be allowed to use, with what kind of action it is."""
    from ..ai import tools

    def fields(t: Any) -> list[dict[str, Any]]:
        schema = t.spec()["input_schema"]
        return [
            {
                "name": k,
                "help": v.get("description", ""),
                "required": k in schema.get("required", []),
                "many": v.get("type") == "array",
            }
            for k, v in schema.get("properties", {}).items()
        ]

    return {"items": [
        {"name": t.name, "label": t.label, "kind": t.kind, "area": t.area, "icon": t.icon, "own": t.name in tools.REGISTRY, "fields": fields(t)}
        for t in tools.available().values()
    ]}  # fmt: skip


class AssistantIn(BaseModel):
    name: str = Field(min_length=2, max_length=60)
    icon: str = "bot"
    description: str = Field("", max_length=300)
    instructions: str = Field("", max_length=8000)
    tools: list[str] = Field(default_factory=list, max_length=100)
    model: str = ""
    enabled: bool = True


class AssistantEdit(AssistantIn):
    version: int


def _check(data: AssistantIn, own_id: str = "") -> dict[str, Any]:
    from ..ai import models, tools

    values = {**data.model_dump(exclude={"version"}), "name": " ".join(data.name.split())}
    if db.one("SELECT 1 FROM assistants WHERE name=? COLLATE NOCASE AND id<>?", values["name"], own_id):
        raise invalid("name", "Another assistant has this name")
    if data.model and data.model not in models.BY_ID:
        raise invalid("model", "Unknown model")
    if not data.instructions.strip():
        raise invalid("instructions", "Say what the assistant should do")
    before = load(own_id)["tools"] if own_id else []
    if unknown := [t for t in data.tools if t not in tools.available() and t not in before]:
        raise invalid("tools", f"Unknown tool: {unknown[0]}")
    return values


@router.post("/assistants", status_code=201)
def create_assistant(data: AssistantIn) -> db.Row:
    values, a_id = _check(data), db.new_id("a")
    db.insert("assistants", id=a_id, **values, created_at=clock.iso())
    db.bump("assistants")
    a = load(a_id)
    audit.write(
        "You",
        f"Create assistant {a['name']}",
        "Allowed",
        detail="; ".join(a["permissions"]),
        link="/assistants",
    )
    return a


@router.put("/assistants/{assistant_id}")
def edit_assistant(assistant_id: str, data: AssistantEdit) -> db.Row:
    with db.tx():
        now = load(assistant_id)
        if now["version"] != data.version:
            raise conflict("assistant", now)
        if now["builtin"]:
            # Who the built-in ones are is part of Lumi. The user chooses the model and whether they are on.
            values: dict[str, Any] = {"model": data.model, "enabled": data.enabled}
        else:
            values = _check(data, assistant_id)
            db.run("UPDATE rules SET who=? WHERE who=?", values["name"], now["name"])
        db.update("assistants", assistant_id, **values, version=data.version + 1)
        db.bump("assistants")
        a = load(assistant_id)
        what = (
            "Switch on"
            if a["enabled"] and not now["enabled"]
            else "Switch off"
            if now["enabled"] and not a["enabled"]
            else "Change"
        )
        audit.write(
            "You",
            f"{what} assistant {a['name']}",
            "Allowed",
            detail="; ".join(a["permissions"]),
            link="/assistants",
        )
    return a


@router.delete("/assistants/{assistant_id}")
def delete_assistant(assistant_id: str) -> dict[str, bool]:
    a = load(assistant_id)
    if a["builtin"]:
        raise ApiError(409, "builtin", "This assistant is part of Lumi.", "You can switch it off instead.")
    db.run("DELETE FROM assistants WHERE id=?", assistant_id)
    db.run("UPDATE chats SET assistant='personal' WHERE assistant=?", assistant_id)
    db.bump("assistants")
    audit.write("You", f"Delete assistant {a['name']}", "Allowed")
    return {"ok": True}
