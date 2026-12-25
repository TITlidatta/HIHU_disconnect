"""What was hidden from the models, whose names are hidden, and the user's own data: take it along or erase it."""

from __future__ import annotations

import asyncio
import json
import shutil
import sqlite3
import tempfile
import zipfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from .. import __version__, clock, config, db
from ..errors import ApiError, invalid, not_found
from . import audit

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS people(
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, email TEXT NOT NULL DEFAULT '', hide INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS masks(
  scope TEXT NOT NULL, token TEXT NOT NULL, value TEXT NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(scope, token));
CREATE TABLE IF NOT EXISTS privacy_log(
  id TEXT PRIMARY KEY, at TEXT NOT NULL, purpose TEXT NOT NULL, assistant TEXT NOT NULL, scope TEXT NOT NULL,
  text TEXT NOT NULL, counts TEXT NOT NULL);
"""
FOLDERS = (
    "imports",
    "outbox",
    "uploads",
    "plugins",
)  # Lumi's own copies. The user's folders are never touched.


@router.get("/privacy")
def overview(page: int = Query(1, ge=1), size: int = Query(10, ge=1, le=100)) -> dict[str, Any]:
    items = db.rows(
        "SELECT * FROM privacy_log ORDER BY at DESC, rowid DESC LIMIT ? OFFSET ?", size, (page - 1) * size
    )
    return {
        "items": [{**r, "counts": json.loads(r["counts"])} for r in items], "total": db.scalar("SELECT COUNT(*) FROM privacy_log"), "page": page, "size": size,
        "people": [{**p, "hide": bool(p["hide"])} for p in db.rows("SELECT * FROM people ORDER BY name")], "allow_reveal": config.current.get("allow_reveal"),
    }  # fmt: skip


@router.post("/privacy/{item_id}/reveal")
def reveal(item_id: str) -> dict[str, str]:
    """What stood there before. Only when the setting allows it, and every look is written down."""
    r = db.one("SELECT * FROM privacy_log WHERE id=?", item_id)
    if not r:
        raise not_found("entry")
    if not config.current.get("allow_reveal"):
        audit.write(
            "You", "Show hidden personal details", "Blocked", "Setting", "Showing them is switched off"
        )
        raise ApiError(
            403, "no_reveal", "Showing hidden details is switched off.", "You can allow it in Settings."
        )
    from ..ai.pii import Masker

    audit.write("You", "Show hidden personal details", "Allowed", "Setting", f"Entry of {r['at'][:16]}")
    return {"text": Masker(r["scope"]).unmask(r["text"])}


class Person(BaseModel):
    name: str = Field(min_length=2, max_length=100)
    email: str = Field("", max_length=200)
    hide: bool = True


@router.post("/people", status_code=201)
def add_person(data: Person) -> dict[str, Any]:
    name = " ".join(data.name.split())
    if db.one("SELECT 1 FROM people WHERE name=?", name):
        raise invalid("name", "This name is on the list already")
    person_id = db.new_id("p")
    db.insert("people", id=person_id, name=name, email=data.email.strip(), hide=data.hide)
    db.bump("privacy")
    return {"id": person_id, "name": name, "email": data.email, "hide": data.hide}


@router.put("/people/{person_id}")
def edit_person(person_id: str, data: Person) -> dict[str, bool]:
    if not db.update(
        "people", person_id, name=" ".join(data.name.split()), email=data.email.strip(), hide=data.hide
    ):
        raise not_found("person")
    db.bump("privacy")
    return {"ok": True}


@router.delete("/people/{person_id}")
def drop_person(person_id: str) -> dict[str, bool]:
    if not db.run("DELETE FROM people WHERE id=?", person_id).rowcount:
        raise not_found("person")
    db.bump("privacy")
    return {"ok": True}


# ---- take it along ----
TABLES = {
    "tasks": "tasks",
    "notes": "notes",
    "events": "events",
    "chats": "chats",
    "documents in the index": "docs",
    "remembered facts": "memories",
    "log entries": "audit",
}


@router.get("/privacy/counts")
def counts() -> dict[str, int]:
    return {words: db.scalar(f"SELECT COUNT(*) FROM {table}") for words, table in TABLES.items()}


README = """This is everything Lumi stored, made on {at} with Lumi {version}.

lumi.db        the database (SQLite), complete
settings.json  your settings
readable/      the same main records as plain JSON
{folders}
It holds personal data in plain text. Keep it in a safe place.
The access token and the API key are not in this file.

To use it on another computer, start Lumi once with an empty data folder like this:
    python start.py --restore path/to/this-file.zip
"""


def _pack(target: Path) -> None:
    data = config.current.data_dir
    with tempfile.TemporaryDirectory() as tmp:
        copy = sqlite3.connect(Path(tmp) / "lumi.db")
        try:
            db.conn().backup(copy)
        finally:
            copy.close()
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
            z.write(Path(tmp) / "lumi.db", "lumi.db")
            if (data / "settings.json").exists():
                z.write(data / "settings.json", "settings.json")
            for table in ("tasks", "notes", "events", "chats", "messages", "memories", "meetings", "people"):
                rows = [
                    {k: v for k, v in r.items() if not isinstance(v, bytes)}
                    for r in db.rows(f"SELECT * FROM {table}")
                ]
                z.writestr(f"readable/{table}.json", json.dumps(rows, ensure_ascii=False, indent=1))
            used = []
            for name in FOLDERS:
                found = [p for p in (data / name).rglob("*") if p.is_file()] if (data / name).is_dir() else []
                for p in found:
                    z.write(p, p.relative_to(data).as_posix())
                if found:
                    used.append(f"{name}/".ljust(15) + "files Lumi keeps itself\n")
            z.writestr(
                "README.txt",
                README.format(
                    at=clock.iso()[:16].replace("T", " "), version=__version__, folders="".join(used)
                ),
            )


@router.get("/privacy/export")
async def export() -> FileResponse:
    folder = Path(tempfile.mkdtemp(prefix="lumi-export-"))
    name = f"lumi-{clock.iso()[:10]}.zip"
    await asyncio.to_thread(_pack, folder / name)
    audit.write("You", "Export all data", "Allowed")
    return FileResponse(
        folder / name,
        media_type="application/zip",
        filename=name,
        background=BackgroundTask(shutil.rmtree, folder, True),
    )


def restore(source: Path, data: Path) -> str:
    """Fills an empty data folder from an export. Never overwrites."""
    if (data / "lumi.db").exists():
        raise SystemExit(f"{data} already holds Lumi data. Choose an empty folder with --data-dir.")
    try:
        with zipfile.ZipFile(source) as z:
            names = [
                n for n in z.namelist() if n in ("lumi.db", "settings.json") or n.split("/")[0] in FOLDERS
            ]
            if "lumi.db" not in names:
                raise SystemExit("This is not a Lumi export: lumi.db is missing in it.")
            data.mkdir(parents=True, exist_ok=True)
            for n in names:
                if not (data / n).resolve().is_relative_to(data.resolve()):
                    raise SystemExit("This file was changed: it tries to write outside the data folder.")
                z.extract(n, data)
    except (OSError, zipfile.BadZipFile) as e:
        raise SystemExit(f"The file could not be read: {e}") from None
    return f"Restored {source.name} into {data}"


# ---- erase ----
class Erase(BaseModel):
    word: str


@router.post("/privacy/erase")
async def erase(data: Erase) -> dict[str, bool]:
    if data.word != "ERASE":
        raise invalid("word", "Type ERASE in capital letters")
    from ..app import feature_modules
    from . import chat, jobs

    # Nothing may write while everything goes.
    for part in (chat, jobs):
        await part.shutdown()
    tables = [
        r["name"]
        for r in db.rows(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%'"
        )
    ]
    db.run("PRAGMA foreign_keys=OFF")
    try:
        with db.tx():
            for t in tables:
                if t not in ("revisions", "idempotency"):
                    db.run(f"DELETE FROM {t}")
            for r in db.rows(
                "SELECT name, sql FROM sqlite_master WHERE type='table' AND sql LIKE '%USING fts5%'"
            ):
                db.run(
                    f"INSERT INTO {r['name']}({r['name']}) VALUES('rebuild')"
                    if "content=" in r["sql"]
                    else f"DELETE FROM {r['name']}"
                )
            db.run("DELETE FROM idempotency")
            for r in db.rows("SELECT name FROM revisions"):
                db.bump(r["name"])
    finally:
        db.run("PRAGMA foreign_keys=ON")
    db.run("VACUUM")
    db.run("PRAGMA wal_checkpoint(TRUNCATE)")
    for name in (*FOLDERS, "backups", "crash-reports"):
        shutil.rmtree(config.current.data_dir / name, ignore_errors=True)
    for m in feature_modules():
        if hasattr(m, "setup"):
            m.setup()
    audit.write(
        "You", "Erase all data", "Allowed", detail="Everything before this entry was removed at your request"
    )
    return {"ok": True}
