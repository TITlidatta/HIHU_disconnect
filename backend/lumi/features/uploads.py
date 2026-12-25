"""Files on their way in: sent in pieces, so they can pause, resume after a break, or be cancelled."""

from __future__ import annotations

import asyncio
import shutil
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Query, Request
from pydantic import BaseModel, Field

from .. import clock, config, db, extract
from ..errors import ApiError, not_found
from . import audit, jobs

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS uploads(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '', path TEXT NOT NULL DEFAULT '', job_id INTEGER, at TEXT NOT NULL);
"""
PIECE = 4 * 1024 * 1024
LARGEST = 1024 * 1024 * 1024


class UploadIn(BaseModel):
    name: str = Field(min_length=1, max_length=250)
    size: int = Field(ge=0)


def imports_dir() -> Path:
    """Uploaded files live here. It is a normal allowed folder, so it shows up in Files."""
    path = config.current.data_dir / "imports"
    if not db.one("SELECT 1 FROM folders WHERE path=?", str(path)):
        path.mkdir(parents=True, exist_ok=True)
        db.insert("folders", id=db.new_id("f"), path=str(path), mode="ro", added_at=clock.iso())
        db.bump("folders")
    return path


def _part(upload_id: str) -> Path:
    path = config.current.data_dir / "partial" / upload_id
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def load(upload_id: str) -> db.Row:
    row = db.one("SELECT * FROM uploads WHERE id=?", upload_id)
    if not row:
        raise not_found("upload")
    return row


def _set(upload_id: str, **values: Any) -> db.Row:
    db.update("uploads", upload_id, **values)
    db.bump("uploads")
    return load(upload_id)


@router.get("/uploads")
def list_uploads() -> dict[str, Any]:
    items = db.rows(
        "SELECT u.*, j.progress, j.note FROM uploads u LEFT JOIN jobs j ON j.id=u.job_id ORDER BY u.at DESC LIMIT 50"
    )
    return {"items": items, "piece": PIECE}


@router.post("/uploads", status_code=201)
def start_upload(data: UploadIn) -> db.Row:
    name = Path(data.name.replace("\\", "/")).name
    status, reason = "uploading", ""
    try:
        extract.check_name(name)
        if data.size > LARGEST:
            raise extract.Unsafe("Blocked: files are limited to 1 GB")
        if data.size == 0:
            raise extract.Unsafe("Blocked: the file is empty")
    except extract.Unsafe as e:
        status, reason = "blocked", str(e)
        audit.write("You", f"Upload {name}", "Blocked", "Safety check", reason)
    upload_id = db.new_id("u")
    db.insert(
        "uploads", id=upload_id, name=name, size=data.size, status=status, reason=reason, at=clock.iso()
    )
    db.bump("uploads")
    return load(upload_id)


@router.put("/uploads/{upload_id}")
async def add_piece(upload_id: str, request: Request, offset: int = Query(ge=0)) -> db.Row:
    row = load(upload_id)
    if row["status"] not in ("uploading", "paused"):
        raise ApiError(409, "not_uploading", "This upload has already ended.", "Start it again.")
    if offset != row["received"]:
        # The browser and the backend disagree after a break: the backend says where to go on.
        raise ApiError(
            409,
            "wrong_offset",
            "The upload continues from another place.",
            "Send the next piece.",
            received=row["received"],
        )
    body = await request.body()
    if len(body) > PIECE or offset + len(body) > row["size"]:
        raise ApiError(413, "too_large", "That piece is too large.", "Start the upload again.")

    def write() -> None:
        with _part(upload_id).open("r+b" if offset else "wb") as f:
            f.seek(offset)
            f.truncate()
            f.write(body)

    await asyncio.to_thread(write)
    received = offset + len(body)
    if received < row["size"]:
        return _set(upload_id, received=received, status="uploading")
    job = jobs.add("import", "Import file", row["name"], priority=2, link="/jobs/schedule", upload=upload_id)
    return _set(upload_id, received=received, status="importing", job_id=job)


@router.post("/uploads/{upload_id}/pause")
def pause_upload(upload_id: str) -> db.Row:
    return _set(upload_id, status="paused") if load(upload_id)["status"] == "uploading" else load(upload_id)


@router.delete("/uploads/{upload_id}")
async def cancel_upload(upload_id: str) -> dict[str, bool]:
    row = load(upload_id)
    if row["status"] == "importing" and row["job_id"]:
        try:
            await jobs.cancel_job(row["job_id"])
        except ApiError:
            pass
    _part(upload_id).unlink(missing_ok=True)
    if row["status"] == "importing" or row["status"] in ("uploading", "paused"):
        _set(upload_id, status="cancelled", reason="Cancelled by you")
    else:
        db.run("DELETE FROM uploads WHERE id=?", upload_id)
        db.bump("uploads")
    return {"ok": True}


# Set by the documents feature: makes imported files searchable.
index_files: Any = None


@jobs.handler("import")
async def _import(job: jobs.Job) -> str:
    row = load(job.payload["upload"])
    part = _part(row["id"])
    target = imports_dir()
    try:
        if not row["path"]:
            named = part.with_name(f"{row['id']}-{row['name']}")
            await asyncio.to_thread(shutil.copyfile, part, named)
            try:
                await asyncio.to_thread(extract.check_content, named)
                if named.suffix.lower() == ".zip":
                    folder = _free(target / Path(row["name"]).stem)
                    files, skipped = await asyncio.to_thread(extract.unzip, named, folder)
                else:
                    out = _free(target / row["name"])
                    await asyncio.to_thread(shutil.move, named, out)
                    files, skipped, folder = [out], [], out
            finally:
                named.unlink(missing_ok=True)
            reason = f"{len(skipped)} files inside were skipped: not documents" if skipped else ""
            row = _set(row["id"], path=str(folder), reason=reason)
        else:
            folder = Path(row["path"])
            files = [p for p in folder.rglob("*") if p.is_file()] if folder.is_dir() else [folder]
        if index_files:
            await index_files(files, job)
    except extract.Unsafe as e:
        audit.write("You", f"Upload {row['name']}", "Blocked", "Safety check", str(e))
        _set(row["id"], status="blocked", reason=str(e))
        part.unlink(missing_ok=True)
        return str(e)
    _set(row["id"], status="done")
    part.unlink(missing_ok=True)
    return f"{len(files)} {'document' if len(files) == 1 else 'documents'} imported"


def _free(path: Path) -> Path:
    n, first = 1, path
    while path.exists():
        n += 1
        path = first.with_name(f"{first.stem} ({n}){first.suffix}")
    return path


def recover() -> None:
    db.run("UPDATE uploads SET status='paused' WHERE status='uploading'")
