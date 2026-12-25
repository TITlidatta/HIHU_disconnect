"""The assistants: who they are and what they may use."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter

from .. import clock, db
from ..errors import not_found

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


def public(r: db.Row) -> db.Row:
    return {
        **r,
        "tools": json.loads(r["tools"]),
        "builtin": bool(r["builtin"]),
        "enabled": bool(r["enabled"]),
    }


def load(assistant_id: str) -> db.Row:
    row = db.one("SELECT * FROM assistants WHERE id=?", assistant_id)
    if not row:
        raise not_found("assistant")
    return public(row)


@router.get("/assistants")
def list_assistants() -> dict[str, Any]:
    return {"items": [public(r) for r in db.rows("SELECT * FROM assistants ORDER BY builtin DESC, rowid")]}
