"""Memory: what Lumi keeps about the user. Each fact knows where it came from, and the user has the last word."""

from __future__ import annotations

import asyncio
import json
from datetime import timedelta
from typing import Any, Literal

import numpy as np
from fastapi import APIRouter
from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import BaseModel, Field

from .. import clock, db
from ..ai import embed, gateway, pii, tools
from ..errors import ApiError, conflict, invalid, not_found
from . import chat

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS memories(
  id TEXT PRIMARY KEY, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', reason TEXT NOT NULL DEFAULT '', source TEXT NOT NULL,
  source_title TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', quote TEXT NOT NULL DEFAULT '', merged TEXT NOT NULL DEFAULT '[]',
  conflict_with TEXT NOT NULL DEFAULT '', used_by TEXT NOT NULL DEFAULT '{}', used_at TEXT, vector BLOB, version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
"""
NEAR, SAME, OLD_DAYS = 0.5, 0.95, 180


class Relation(BaseModel):
    relation: Literal["same", "conflict", "different"] = Field(
        description="same: they say the same thing. conflict: both cannot be true at once. different: anything else."
    )
    merged: str = Field(
        description="When they say the same: one short sentence that keeps every detail. Otherwise empty."
    )


def _vector(text: str) -> bytes | None:
    v = embed.vectors([text])
    return v[0].tobytes() if v is not None else None


def load(memory_id: str) -> db.Row:
    row = db.one("SELECT * FROM memories WHERE id=?", memory_id)
    if not row:
        raise not_found("memory")
    return row


def public(r: db.Row) -> dict[str, Any]:
    used, other = (
        json.loads(r["used_by"]),
        db.one("SELECT id, text FROM memories WHERE id=?", r["conflict_with"])
        if r["conflict_with"]
        else None,
    )
    return {
        **{k: v for k, v in r.items() if k != "vector"},
        "merged": json.loads(r["merged"]),
        "used_by": used,
        "uses": sum(used.values()),
        "conflict": other,
    }


def _score(text: str, rows: list[db.Row]) -> list[tuple[float, db.Row]]:
    """How near each memory is to the text: by meaning, or by shared words when there is no model."""
    vec = embed.vectors([text])
    words = set(text.lower().split())
    out = []
    for r in rows:
        if vec is not None and r["vector"] and len(r["vector"]) == vec.shape[1] * 4:
            near = float(np.frombuffer(r["vector"], np.float32) @ vec[0])
        else:
            other = set(r["text"].lower().split())
            near = len(words & other) / max(1, len(words | other))
        out.append((near, r))
    return sorted(out, key=lambda x: -x[0])


async def _relate(a: str, b: str) -> Relation:
    try:
        ask = [
            SystemMessage("Compare two things remembered about the same user."),
            HumanMessage(f"1. {a}\n2. {b}"),
        ]
        return await gateway.structured(Relation, ask, gateway.Ctx("memory", "Memory"))
    except ApiError:
        return Relation(relation="different", merged="")  # both stay, "Clean up" can look again


async def _join(keep: db.Row, other_text: str, relation: Relation, other: db.Row | None = None) -> None:
    text = relation.merged.strip() or keep["text"]
    merged = [*json.loads(keep["merged"]), other_text, *(json.loads(other["merged"]) if other else [])]
    used = json.loads(keep["used_by"])
    for k, n in (json.loads(other["used_by"]) if other else {}).items():
        used[k] = used.get(k, 0) + n
    vector = await asyncio.to_thread(_vector, text)
    with db.tx():
        db.update(
            "memories",
            keep["id"],
            text=text,
            merged=merged,
            used_by=used,
            vector=vector,
            version=keep["version"] + 1,
            updated_at=clock.iso(),
        )
        if other:
            db.run("DELETE FROM memories WHERE id=?", other["id"])


def _clash(a: str, b: str) -> None:
    for one, two in ((a, b), (b, a)):
        db.update("memories", one, status="conflict", conflict_with=two, updated_at=clock.iso())


async def add(text: str, source: str, title: str = "", link: str = "", quote: str = "") -> tuple[db.Row, str]:
    """Returns the memory and what happened: added, merged or conflict."""
    text = " ".join(text.split())
    if any(pii._luhn(m[0]) for m in pii.CARD.finditer(text)) or any(
        w in text.lower() for w in ("password is", "passwort ist", "pin is")
    ):
        raise ApiError(400, "secret", "Lumi does not remember passwords or card numbers.")
    near = await asyncio.to_thread(
        _score, text, db.rows("SELECT * FROM memories WHERE status IN ('active','conflict')")
    )
    relation = Relation(relation="different", merged="")
    if near and near[0][0] >= SAME:
        relation = Relation(relation="same", merged="")
    elif near and near[0][0] >= NEAR:
        relation = await _relate(near[0][1]["text"], text)
    try:
        if relation.relation == "same":
            await _join(near[0][1], text, relation)
            return load(near[0][1]["id"]), "merged"
        memory_id, now = db.new_id("y"), clock.iso()
        vector = await asyncio.to_thread(_vector, text)
        db.insert(
            "memories",
            id=memory_id,
            text=text,
            source=source,
            source_title=title,
            link=link,
            quote=quote[:500],
            vector=vector,
            created_at=now,
            updated_at=now,
        )
        if relation.relation == "conflict":
            _clash(memory_id, near[0][1]["id"])
            return load(memory_id), "conflict"
        return load(memory_id), "added"
    finally:
        db.bump("memory")


@chat.context.append
def _context(question: str, assistant: str) -> str:
    """The memories that fit the question. Facts in conflict are left out until the user decides."""
    rows = db.rows("SELECT * FROM memories WHERE status='active' ORDER BY updated_at DESC")
    if not rows:
        return ""
    # The first reply does not wait for the embedding model to load.
    chosen = [r for near, r in _score(question, rows) if near >= 0.15][:6] if embed.loaded() else rows[:6]
    for r in chosen:
        used = json.loads(r["used_by"])
        used[assistant] = used.get(assistant, 0) + 1
        db.update("memories", r["id"], used_by=used, used_at=clock.iso())
    if not chosen:
        return ""
    db.bump("memory")
    return "What you remember about the user (use it when it helps, do not recite it):\n" + "\n".join(
        f"- {r['text']}" for r in chosen
    )


# ---- tools ----
class Fact(BaseModel):
    text: str = Field(
        min_length=3,
        max_length=300,
        description="One short sentence about the user that will still be true later",
    )
    quote: str = Field("", max_length=500, description="The user's own words it comes from")


class MemoryId(BaseModel):
    memory_id: str


@tools.tool("remember", "Remember", "create", "memory", "brain", lambda a: f"Remember “{a.text}”")
async def remember(a: Fact, ctx: gateway.Ctx) -> tools.Result:
    """Keep a lasting fact or preference the user told you about themself. Use it when they say one, not for one-time requests."""
    title = db.scalar("SELECT title FROM chats WHERE id=?", ctx.scope) or ""
    row, what = await add(a.text, "chat", title, f"/chat/{ctx.scope}" if title else "", a.quote)
    note = {
        "added": "Remembered.",
        "merged": "Joined with what you already knew.",
        "conflict": "It conflicts with something you knew. The user must choose in Memory.",
    }[what]
    undo = {"tool": "forget", "args": {"memory_id": row["id"]}} if what == "added" else None
    return tools.Result(
        note,
        tools.card(
            "brain", f"Remembered “{row['text']}”", note if what != "added" else "", "/memory", "View memory"
        ),
        undo,
    )


@tools.tool(
    "search_memory", "Search memory", "read", "memory", "brain", lambda a: f"Search memory for “{a.query}”"
)
async def search_memory(a: tools.Find, ctx: gateway.Ctx) -> tools.Result:
    """Look up what you remember about the user."""
    found = await asyncio.to_thread(_score, a.query, db.rows("SELECT * FROM memories WHERE status='active'"))
    return tools.Result("\n".join(f"- {r['text']}" for _, r in found[:10]) or "Nothing remembered.")


def _forget(a: MemoryId, ctx: gateway.Ctx) -> tools.Result:
    forget(a.memory_id)
    return tools.Result("Forgotten.")


tools.UNDO_ONLY["forget"] = tools.Tool(
    "forget", "Forget", "delete", "undo", "trash-2", "", MemoryId, _forget, lambda a: "Forget a fact"
)


# ---- routes ----
class NewMemory(BaseModel):
    text: str = Field(min_length=3, max_length=300)


class Edit(NewMemory):
    version: int


class Choice(BaseModel):
    keep: str


@router.get("/memory")
def list_memory(q: str = "") -> dict[str, Any]:
    order = "ORDER BY CASE status WHEN 'conflict' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, updated_at DESC, rowid DESC"
    rows = db.rows(f"SELECT * FROM memories {order}")
    if q.strip():
        words = q.lower().split()
        rows = [
            r
            for r in rows
            if all(w in f"{r['text']} {r['quote']} {r['source_title']}".lower() for w in words)
        ]
    return {"items": [public(r) for r in rows], "revision": db.revision("memory")}


@router.post("/memory", status_code=201)
async def add_memory(data: NewMemory) -> dict[str, Any]:
    row, what = await add(data.text, "you", quote=data.text)
    return {**public(row), "result": what}


@router.put("/memory/{memory_id}")
async def edit_memory(memory_id: str, data: Edit) -> dict[str, Any]:
    text = " ".join(data.text.split())
    vector = await asyncio.to_thread(_vector, text)
    with db.tx():
        now = load(memory_id)
        if now["version"] != data.version:
            raise conflict("memory", public(now))
        db.update(
            "memories",
            memory_id,
            text=text,
            vector=vector,
            version=now["version"] + 1,
            updated_at=clock.iso(),
        )
        db.bump("memory")
    return public(load(memory_id))


@router.delete("/memory/{memory_id}")
def forget(memory_id: str) -> dict[str, bool]:
    """Really gone, not only hidden."""
    load(memory_id)
    with db.tx():
        db.run("UPDATE memories SET status='active', conflict_with='' WHERE conflict_with=?", memory_id)
        db.run("DELETE FROM memories WHERE id=?", memory_id)
        db.bump("memory")
    return {"ok": True}


@router.post("/memory/{memory_id}/choose")
def choose(memory_id: str, data: Choice) -> dict[str, Any]:
    """Settles a conflict: one fact stays, the other is no longer used."""
    r = load(memory_id)
    pair = {memory_id, r["conflict_with"]}
    if r["status"] != "conflict" or data.keep not in pair:
        raise invalid("keep", "Choose one of the two facts")
    other = next(iter(pair - {data.keep}))
    with db.tx():
        db.update("memories", data.keep, status="active", conflict_with="", updated_at=clock.iso())
        db.update(
            "memories",
            other,
            status="dropped",
            conflict_with="",
            reason="you chose the other one",
            updated_at=clock.iso(),
        )
        db.bump("memory")
    return public(load(data.keep))


@router.post("/memory/{memory_id}/restore")
def restore(memory_id: str) -> dict[str, Any]:
    load(memory_id)
    db.update("memories", memory_id, status="active", reason="", updated_at=clock.iso())
    db.bump("memory")
    return public(load(memory_id))


@router.post("/memory/clean")
async def clean_up() -> dict[str, int]:
    """Joins facts that say the same, marks conflicts, and drops what was never used for half a year."""
    count = {"merged": 0, "conflicts": 0, "dropped": 0}
    limit = clock.iso(clock.now() - timedelta(days=OLD_DAYS))
    for r in db.rows(
        "SELECT id FROM memories WHERE status='active' AND source<>'you' AND COALESCE(used_at, created_at)<?",
        limit,
    ):
        db.update(
            "memories",
            r["id"],
            status="dropped",
            reason="too old, not used for 180 days",
            updated_at=clock.iso(),
        )
        count["dropped"] += 1
    asked, gone = 0, set()
    rows = db.rows("SELECT * FROM memories WHERE status='active' ORDER BY created_at")
    for i, a in enumerate(rows):
        if a["id"] in gone or not rows[i + 1 :]:
            continue
        for near, b in await asyncio.to_thread(_score, a["text"], rows[i + 1 :]):
            if near < NEAR or asked >= 20 or a["id"] in gone:
                break
            if b["id"] in gone:
                continue
            asked += near < SAME
            relation = (
                Relation(relation="same", merged="") if near >= SAME else await _relate(a["text"], b["text"])
            )
            if relation.relation == "same":
                await _join(load(a["id"]), b["text"], relation, b)
                gone.add(b["id"])
                count["merged"] += 1
            elif relation.relation == "conflict":
                _clash(a["id"], b["id"])
                gone |= {a["id"], b["id"]}
                count["conflicts"] += 1
    db.bump("memory")
    return count
