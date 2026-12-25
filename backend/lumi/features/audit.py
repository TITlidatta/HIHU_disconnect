"""The audit log: every action with the rule that decided it. Each entry seals the one before it."""

from __future__ import annotations

import csv
import hashlib
import io
import json
from datetime import timedelta
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Query, Response

from .. import clock, config, db
from .tasks import like

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, who TEXT NOT NULL, what TEXT NOT NULL, decision TEXT NOT NULL,
  rule TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', prev TEXT NOT NULL, hash TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
"""
START = "0" * 64


def _seal(entry: dict[str, Any]) -> str:
    keys = ("id", "at", "who", "what", "decision", "rule", "detail", "link", "prev")
    return hashlib.sha256(json.dumps([entry[k] for k in keys], ensure_ascii=False).encode()).hexdigest()


def write(
    who: str,
    what: str,
    decision: str,
    rule: str = "",
    detail: str = "",
    link: str = "",
    at: str | None = None,
) -> int:
    """decision: Allowed, Approved by you, Denied by you, Expired, Blocked, Would do, Undone."""
    with db.tx():
        last = db.one("SELECT id, hash FROM audit ORDER BY id DESC LIMIT 1") or {"id": 0, "hash": START}
        entry = {
            "id": last["id"] + 1, "at": at or clock.iso(), "who": who, "what": what[:300], "decision": decision,
            "rule": rule, "detail": detail[:1000], "link": link, "prev": last["hash"],
        }  # fmt: skip
        db.insert("audit", **entry, hash=_seal(entry))
        db.set_kv("audit_head", {"id": entry["id"], "hash": _seal(entry)})
        db.bump("audit")
        return entry["id"]


def verify() -> dict[str, Any]:
    prev, expected, checked = START, 1, 0
    for row in db.conn().execute("SELECT * FROM audit ORDER BY id"):
        e = dict(row)
        if e["id"] != expected:
            return _broken(expected, checked, f"Entry {expected} was removed.")
        if e["prev"] != prev or _seal(e) != e["hash"]:
            return _broken(e["id"], checked, f"Entry {e['id']} was changed after it was written.")
        prev, expected, checked = e["hash"], expected + 1, checked + 1
    head = db.get_kv("audit_head", {"id": 0, "hash": START})
    if head["id"] != expected - 1 or head["hash"] != prev:
        return _broken(expected, checked, "The newest entries were removed or rewritten.")
    return {
        "ok": True,
        "checked": checked,
        "bad_id": None,
        "message": f"{checked:,} entries checked. No change found.",
        "at": clock.iso(),
    }


def _broken(entry_id: int, checked: int, message: str) -> dict[str, Any]:
    return {"ok": False, "checked": checked, "bad_id": entry_id, "message": message, "at": clock.iso()}


def _where(q: str, who: str, decision: str, period: str) -> tuple[str, list[Any]]:
    where, args = ["1=1"], []
    if q.strip():
        where.append(
            "(what LIKE ? ESCAPE '\\' OR who LIKE ? ESCAPE '\\' OR rule LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')"
        )
        args += [like(q.strip())] * 4
    for column, value in (("who", who), ("decision", decision)):
        if value:
            where.append(f"{column}=?")
            args.append(value)
    if period in ("today", "week", "month"):
        zone = ZoneInfo(config.current.get("timezone"))
        start = clock.now().astimezone(zone).replace(hour=0, minute=0, second=0, microsecond=0)
        where.append("at >= ?")
        args.append(clock.iso(start - timedelta(days={"today": 0, "week": 6, "month": 29}[period])))
    return " AND ".join(where), args


@router.get("/audit")
def list_audit(
    q: str = "", who: str = "", decision: str = "", period: str = "all",
    page: int = Query(1, ge=1), size: int = Query(100, ge=1, le=500),
) -> dict[str, Any]:  # fmt: skip
    clause, args = _where(q, who, decision, period)
    return {
        "items": db.rows(f"SELECT id, at, who, what, decision, rule, detail, link FROM audit WHERE {clause} ORDER BY id DESC LIMIT ? OFFSET ?", *args, size, (page - 1) * size),
        "total": db.scalar(f"SELECT COUNT(*) FROM audit WHERE {clause}", *args), "page": page, "size": size,
        "all": db.scalar("SELECT COUNT(*) FROM audit"), "people": [r["who"] for r in db.rows("SELECT DISTINCT who FROM audit ORDER BY 1")],
        "decisions": [r["decision"] for r in db.rows("SELECT DISTINCT decision FROM audit ORDER BY 1")], "revision": db.revision("audit"),
    }  # fmt: skip


@router.post("/audit/verify")
def verify_log() -> dict[str, Any]:
    return verify()


@router.get("/audit/export")
def export_log() -> Response:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["id", "at", "who", "what", "decision", "rule", "detail", "prev", "hash"])
    for r in db.conn().execute(
        "SELECT id, at, who, what, decision, rule, detail, prev, hash FROM audit ORDER BY id"
    ):
        # A leading = + - @ would run as a formula in a spreadsheet.
        writer.writerow([f"'{v}" if isinstance(v, str) and v[:1] in "=+-@" else v for v in r])
    return Response(out.getvalue(), media_type="text/csv; charset=utf-8")
