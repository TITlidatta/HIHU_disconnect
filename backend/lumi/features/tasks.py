"""Tasks: the backend does the search, sort, filter and paging."""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, field_validator

from .. import clock, config, db
from ..errors import conflict, not_found

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', project TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium', due_at TEXT, done INTEGER NOT NULL DEFAULT 0, done_at TEXT,
  source TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE INDEX IF NOT EXISTS tasks_due ON tasks(deleted_at, done, due_at);
"""
SORTS = {
    "due": "due_at IS NULL, due_at, title", "-due": "due_at IS NULL, due_at DESC, title",
    "priority": "CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, due_at IS NULL, due_at",
    "title": "title COLLATE NOCASE", "updated": "updated_at DESC",
}  # fmt: skip


class TaskIn(BaseModel):
    title: str = Field(max_length=120)
    notes: str = Field("", max_length=2000)
    project: str = Field("", max_length=60)
    priority: Literal["high", "medium", "low"] = "medium"
    due_at: str | None = None

    @field_validator("title")
    @classmethod
    def has_title(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Give the task a title")
        return v.strip()

    @field_validator("due_at")
    @classmethod
    def real_date(cls, v: str | None) -> str | None:
        try:
            return clock.iso(clock.parse(v)) if v else None
        except ValueError:
            raise ValueError("That date does not exist") from None


class TaskEdit(TaskIn):
    version: int
    done: bool = False


def like(text: str) -> str:
    return "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def public(row: db.Row) -> db.Row:
    return {**row, "done": bool(row["done"])}


def get(task_id: str) -> db.Row:
    row = db.one("SELECT * FROM tasks WHERE id=?", task_id)
    if not row:
        raise not_found("task")
    return public(row)


def create(data: TaskIn, source: str = "") -> db.Row:
    now, task_id = clock.iso(), db.new_id("t")
    db.insert("tasks", id=task_id, **data.model_dump(), source=source, created_at=now, updated_at=now)
    db.bump("tasks")
    return get(task_id)


def change(task_id: str, version: int | None, **values: Any) -> db.Row:
    """Save only when nobody saved in between (version None means: last one wins)."""
    with db.tx():
        now = get(task_id)
        if version is not None and now["version"] != version:
            raise conflict("task", now)
        if "done" in values:
            values["done_at"] = (now["done_at"] or clock.iso()) if values["done"] else None
        db.update("tasks", task_id, **values, version=now["version"] + 1, updated_at=clock.iso())
        db.bump("tasks")
        return get(task_id)


def today_ends() -> str:
    zone = ZoneInfo(config.current.get("timezone"))
    start = clock.now().astimezone(zone).replace(hour=0, minute=0, second=0, microsecond=0)
    return clock.iso(start + timedelta(days=1))


@router.get("/tasks")
def list_tasks(
    q: str = "", status: Literal["open", "today", "done", "all", "trash"] = "open", project: str = "",
    sort: Literal["due", "-due", "priority", "title", "updated"] = "due",
    page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=200),
) -> dict[str, Any]:  # fmt: skip
    where, args = ["deleted_at IS NOT NULL" if status == "trash" else "deleted_at IS NULL"], []
    if status in ("open", "today"):
        where.append("done=0")
    if status == "done":
        where.append("done=1")
    if status == "today":
        where.append("due_at < ?")
        args.append(today_ends())
    if project:
        where.append("project=?")
        args.append(project)
    if q.strip():
        where.append("(title LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\' OR project LIKE ? ESCAPE '\\')")
        args += [like(q.strip())] * 3
    clause = " AND ".join(where)
    items = db.rows(
        f"SELECT * FROM tasks WHERE {clause} ORDER BY {SORTS[sort]}, id LIMIT ? OFFSET ?",
        *args,
        size,
        (page - 1) * size,
    )
    counts = db.one(
        "SELECT COUNT(*) AS 'all', COALESCE(SUM(done=0),0) AS open FROM tasks WHERE deleted_at IS NULL"
    )
    return {
        "items": [public(r) for r in items], "page": page, "size": size,
        "total": db.scalar(f"SELECT COUNT(*) FROM tasks WHERE {clause}", *args), "counts": counts,
        "projects": [r["project"] for r in db.rows("SELECT DISTINCT project FROM tasks WHERE project<>'' ORDER BY 1")],
        "revision": db.revision("tasks"),
    }  # fmt: skip


@router.post("/tasks", status_code=201)
def create_task(data: TaskIn) -> db.Row:
    return create(data)


@router.get("/tasks/{task_id}")
def read_task(task_id: str) -> db.Row:
    return get(task_id)


@router.put("/tasks/{task_id}")
def edit_task(task_id: str, data: TaskEdit) -> db.Row:
    return change(task_id, data.version, **data.model_dump(exclude={"version"}))


@router.delete("/tasks/{task_id}")
def delete_task(task_id: str) -> db.Row:
    return change(task_id, None, deleted_at=clock.iso())


@router.post("/tasks/{task_id}/restore")
def restore_task(task_id: str) -> db.Row:
    return change(task_id, None, deleted_at=None)
