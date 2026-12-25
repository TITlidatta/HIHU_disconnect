"""Notes with full-text search, a history of versions, and one Trash for tasks, notes and events."""

from __future__ import annotations

import json
import re
from datetime import timedelta
from typing import Any, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from .. import clock, config, db
from ..errors import ApiError, conflict, not_found

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS notes(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', project TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]', pinned INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS note_versions(
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, version INTEGER NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL, author TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', at TEXT NOT NULL,
  PRIMARY KEY(note_id, version));
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(id UNINDEXED, title, body, tokenize='unicode61 remove_diacritics 2');
"""
# Autosaves that follow each other quickly become one entry in the history.
MERGE_WITHIN = timedelta(minutes=2)


class NoteIn(BaseModel):
    title: str = Field("Untitled note", max_length=200)
    body: str = Field("", max_length=500_000)
    project: str = Field("", max_length=60)
    tags: list[str] = Field(default_factory=list, max_length=20)
    pinned: bool = False


class NoteEdit(NoteIn):
    version: int
    reason: str = Field("", max_length=120)


def public(row: db.Row) -> db.Row:
    return {**row, "tags": json.loads(row["tags"]), "pinned": bool(row["pinned"])}


def get(note_id: str) -> db.Row:
    row = db.one("SELECT * FROM notes WHERE id=?", note_id)
    if not row:
        raise not_found("note")
    row["versions"] = db.scalar("SELECT COUNT(*) FROM note_versions WHERE note_id=?", note_id)
    return public(row)


def _index(note_id: str, title: str, body: str) -> None:
    db.run("DELETE FROM notes_fts WHERE id=?", note_id)
    db.insert("notes_fts", id=note_id, title=title, body=body)


def create(data: NoteIn, author: str = "You") -> db.Row:
    now, note_id = clock.iso(), db.new_id("n")
    with db.tx():
        db.insert("notes", id=note_id, **data.model_dump(), created_at=now, updated_at=now)
        db.insert(
            "note_versions",
            note_id=note_id,
            version=1,
            title=data.title,
            body=data.body,
            author=author,
            at=now,
        )
        _index(note_id, data.title, data.body)
        db.bump("notes")
    return get(note_id)


def save(
    note_id: str, version: int | None, *, author: str = "You", reason: str = "", **values: Any
) -> db.Row:
    with db.tx():
        now = get(note_id)
        if version is not None and now["version"] != version:
            raise conflict("note", now)
        text_changed = any(values.get(k, now[k]) != now[k] for k in ("title", "body"))
        new = now["version"] + 1
        db.update("notes", note_id, **values, version=new, updated_at=clock.iso())
        if text_changed or reason:
            last = db.one(
                "SELECT * FROM note_versions WHERE note_id=? ORDER BY version DESC LIMIT 1", note_id
            )
            if (
                last and not reason and not last["reason"] and last["author"] == author and last["version"] > 1
                and clock.now() - clock.parse(last["at"]) < MERGE_WITHIN
            ):  # fmt: skip
                db.run("DELETE FROM note_versions WHERE note_id=? AND version=?", note_id, last["version"])
            title, body = values.get("title", now["title"]), values.get("body", now["body"])
            db.insert(
                "note_versions",
                note_id=note_id,
                version=new,
                title=title,
                body=body,
                author=author,
                reason=reason,
                at=clock.iso(),
            )
            _index(note_id, title, body)
        db.bump("notes")
        return get(note_id)


def fts_query(text: str) -> str:
    """User words as a safe FTS query: every word must match, the last one may be unfinished."""
    words = re.findall(r"\w+", text, re.UNICODE)
    return " ".join(f'"{w}"' for w in words[:-1]) + (f' "{words[-1]}"*' if words else "")


def search(
    q: str, clause: str = "n.deleted_at IS NULL", limit: int = 50, offset: int = 0
) -> tuple[list[db.Row], int]:
    """Matches are wrapped in \\x01 and \\x02, never in HTML."""
    query = fts_query(q)
    if not query:
        return [], 0
    base = f"FROM notes_fts f JOIN notes n ON n.id=f.id WHERE notes_fts MATCH ? AND {clause}"
    items = db.rows(
        "SELECT n.*, snippet(notes_fts, 2, char(1), char(2), '…', 18) AS snippet, "
        f"highlight(notes_fts, 1, char(1), char(2)) AS marked_title {base} ORDER BY bm25(notes_fts, 0, 4, 1) LIMIT ? OFFSET ?",
        query, limit, offset,
    )  # fmt: skip
    return items, db.scalar(f"SELECT COUNT(*) {base}", query)


@router.get("/notes")
def list_notes(
    q: str = "", view: Literal["all", "pinned", "trash"] = "all",
    page: int = Query(1, ge=1), size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:  # fmt: skip
    clause = {
        "all": "n.deleted_at IS NULL",
        "pinned": "n.deleted_at IS NULL AND n.pinned=1",
        "trash": "n.deleted_at IS NOT NULL",
    }[view]
    offset = (page - 1) * size
    if q.strip():
        items, total = search(q, clause, size, offset)
    else:
        items = db.rows(
            "SELECT n.*, substr(n.body,1,160) AS snippet, n.title AS marked_title "
            f"FROM notes n WHERE {clause} ORDER BY n.pinned DESC, n.updated_at DESC, n.id LIMIT ? OFFSET ?", size, offset
        )  # fmt: skip
        total = db.scalar(f"SELECT COUNT(*) FROM notes n WHERE {clause}")
    for i in items:
        i.pop("body")
    counts = db.one(
        "SELECT COALESCE(SUM(deleted_at IS NULL),0) AS 'all', COALESCE(SUM(deleted_at IS NULL AND pinned),0) AS pinned, "
        "COALESCE(SUM(deleted_at IS NOT NULL),0) AS trash FROM notes"
    )
    return {"items": [public(r) for r in items], "total": total, "page": page, "size": size, "counts": counts, "revision": db.revision("notes")}  # fmt: skip


@router.post("/notes", status_code=201)
def create_note(data: NoteIn) -> db.Row:
    return create(data)


@router.get("/notes/{note_id}")
def read_note(note_id: str) -> db.Row:
    return get(note_id)


@router.put("/notes/{note_id}")
def edit_note(note_id: str, data: NoteEdit) -> db.Row:
    return save(note_id, data.version, **data.model_dump(exclude={"version"}))


@router.delete("/notes/{note_id}")
def delete_note(note_id: str) -> db.Row:
    return save(note_id, None, deleted_at=clock.iso())


@router.post("/notes/{note_id}/restore")
def undelete_note(note_id: str) -> db.Row:
    return save(note_id, None, deleted_at=None)


@router.get("/notes/{note_id}/versions")
def versions(note_id: str) -> dict[str, Any]:
    note = get(note_id)
    items = db.rows("SELECT * FROM note_versions WHERE note_id=? ORDER BY version DESC", note_id)
    return {"note": note, "items": items}


@router.post("/notes/{note_id}/versions/{version}/restore")
def restore_version(note_id: str, version: int) -> db.Row:
    old = db.one("SELECT * FROM note_versions WHERE note_id=? AND version=?", note_id, version)
    if not old:
        raise not_found("version")
    return save(note_id, None, title=old["title"], body=old["body"], reason=f"restored v{version}")


# ---- Trash, shared by every kind of record ----
TRASH = {"task": "tasks", "note": "notes", "event": "events"}


@router.get("/trash")
def trash() -> dict[str, Any]:
    items = []
    for kind, table in TRASH.items():
        if db.scalar("SELECT 1 FROM sqlite_master WHERE name=?", table):
            items += db.rows(
                f"SELECT id, title, deleted_at, '{kind}' AS kind FROM {table} WHERE deleted_at IS NOT NULL"
            )
    items.sort(key=lambda r: r["deleted_at"], reverse=True)
    return {"items": items, "days": config.current.get("trash_days")}


@router.post("/trash/{kind}/{item_id}/restore")
def restore_any(kind: str, item_id: str) -> dict[str, bool]:
    if kind not in TRASH:
        raise ApiError(404, "not_found", "Unknown kind of item.")
    table = TRASH[kind]
    if not db.run(f"UPDATE {table} SET deleted_at=NULL, version=version+1 WHERE id=?", item_id).rowcount:
        raise not_found(kind)
    db.bump(table)
    return {"ok": True}


def recover() -> None:
    """On start, remove items that have been in Trash for too long."""
    limit = clock.iso(clock.now() - timedelta(days=config.current.get("trash_days")))
    for table in TRASH.values():
        if db.scalar("SELECT 1 FROM sqlite_master WHERE name=?", table):
            db.run(f"DELETE FROM {table} WHERE deleted_at < ?", limit)
    db.run("DELETE FROM notes_fts WHERE id NOT IN (SELECT id FROM notes)")
    db.run("DELETE FROM idempotency WHERE at < ?", clock.iso(clock.now() - timedelta(days=2)))
