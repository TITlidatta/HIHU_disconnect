"""The folders Lumi may use. Every file access in the whole backend goes through `allowed`."""

from __future__ import annotations

import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel

from .. import clock, config, db
from ..errors import ApiError, invalid, not_found
from . import audit

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS folders(
  id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, mode TEXT NOT NULL, added_at TEXT NOT NULL);
"""


# Features that keep something about a folder remove it here.
on_forget: list[Any] = []


class FolderIn(BaseModel):
    path: str
    mode: Literal["rw", "ro"] = "ro"


def folders() -> list[db.Row]:
    return db.rows("SELECT * FROM folders ORDER BY added_at")


def inside(path: Path, folder: str) -> bool:
    try:
        return path.is_relative_to(Path(folder))
    except (ValueError, OSError):
        return False


def folder_of(path: str | Path) -> db.Row | None:
    """The allowed folder that holds the path, after links and '..' are resolved."""
    real = Path(os.path.realpath(path))
    return max((f for f in folders() if inside(real, f["path"])), key=lambda f: len(f["path"]), default=None)


def allowed(path: str | Path, *, who: str = "You", write: bool = False) -> Path:
    real = Path(os.path.realpath(path))
    folder = folder_of(real)
    if folder is None:
        audit.write(
            who,
            f"{'Write' if write else 'Read'} {real}",
            "Blocked",
            "Folder rule",
            "Outside the allowed folders",
        )
        raise ApiError(
            403,
            "outside_folder",
            "That folder is outside the folders you allowed.",
            "Add it if you want Lumi to use it.",
            path=str(real),
        )
    if write and folder["mode"] != "rw":
        audit.write(who, f"Write {real}", "Blocked", "Folder rule", "The folder is read only")
        raise ApiError(
            403,
            "read_only",
            "That folder is read only.",
            "Change it to read and write to allow this.",
            path=str(real),
        )
    return real


def add_folder(path: str, mode: str) -> db.Row:
    if not path.strip() or not Path(path.strip()).is_absolute():
        raise invalid("path", "Enter the full path, such as D:\\Work\\Alpha")
    real = Path(os.path.realpath(path.strip()))
    if not real.is_dir():
        raise invalid("path", "This folder does not exist on this computer")
    if real == Path(real.anchor):
        raise invalid("path", "A whole drive is too much. Pick a folder inside it")
    data, root = config.current.data_dir, config.ROOT
    # Lumi's own database and its .env must never be readable by an assistant.
    if real == data or data.is_relative_to(real) or root.is_relative_to(real):
        raise invalid("path", "This folder holds Lumi's own files. Pick another one")
    if db.one("SELECT 1 FROM folders WHERE path=?", str(real)):
        db.run("UPDATE folders SET mode=? WHERE path=?", mode, str(real))
    else:
        db.insert("folders", id=db.new_id("f"), path=str(real), mode=mode, added_at=clock.iso())
    db.bump("folders")
    audit.write(
        "You",
        f"Allow folder {real}",
        "Allowed",
        "Folder rule",
        "Read and write" if mode == "rw" else "Read only",
    )
    return db.one("SELECT * FROM folders WHERE path=?", str(real)) or {}


@router.get("/folders")
def list_folders() -> dict[str, Any]:
    return {"items": [{**f, "exists": Path(f["path"]).is_dir()} for f in folders()]}


@router.post("/folders", status_code=201)
def allow_folder(data: FolderIn) -> db.Row:
    return add_folder(data.path, data.mode)


@router.delete("/folders/{folder_id}")
def forget_folder(folder_id: str) -> dict[str, bool]:
    f = db.one("SELECT * FROM folders WHERE id=?", folder_id)
    if not f:
        raise not_found("folder")
    db.run("DELETE FROM folders WHERE id=?", folder_id)
    for forget in on_forget:
        forget(f["path"])
    db.bump("folders")
    audit.write("You", f"Stop using folder {f['path']}", "Allowed", "Folder rule")
    return {"ok": True}


@router.get("/files")
def browse(path: str = Query()) -> dict[str, Any]:
    real = allowed(path)
    if not real.is_dir():
        raise ApiError(
            404, "not_found", "That folder does not exist any more.", "It may have been moved or renamed."
        )
    items = []
    try:
        for entry in os.scandir(real):
            # A link that leads outside is not shown at all.
            if entry.name.startswith((".", "~$")) or folder_of(entry.path) is None:
                continue
            try:
                stat = entry.stat()
            except OSError:
                continue
            items.append({
                "name": entry.name, "path": entry.path, "is_dir": entry.is_dir(), "size": stat.st_size,
                "modified": clock.iso(datetime.fromtimestamp(stat.st_mtime, UTC)),
            })  # fmt: skip
    except PermissionError:
        raise ApiError(
            403,
            "no_access",
            "This computer does not let Lumi open this folder.",
            "Check the folder's permissions.",
        ) from None
    items.sort(key=lambda i: (not i["is_dir"], i["name"].lower()))
    folder = folder_of(real) or {}
    parent = real.parent if folder_of(real.parent) else None
    return {"path": str(real), "folder": folder["path"], "mode": folder["mode"], "parent": str(parent) if parent else None, "items": items[:2000], "total": len(items)}  # fmt: skip
