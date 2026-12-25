"""Chats. A reply is written by a background task, so it goes on when the browser tab is closed,
and a client that lost the connection picks up exactly where it was."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage
from pydantic import BaseModel, Field

from .. import clock, db, extract
from ..ai import agent, gateway, pii
from ..errors import ApiError, not_found
from . import assistants, usage
from .tasks import like

log = logging.getLogger("lumi")
router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS chats(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, assistant TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS messages(
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, role TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL, assistant TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', cards TEXT NOT NULL DEFAULT '[]',
  files TEXT NOT NULL DEFAULT '[]', error TEXT, extra TEXT NOT NULL DEFAULT '{}', resumed INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0, cost_nano INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL, finished_at TEXT);
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, at);
"""
HISTORY = 30
CONTINUE = (
    "Your last reply was cut off. Go on exactly after its last character. Do not repeat any of it, do not greet, "
    "do not comment on the interruption."
)


class Live(agent.Reporter):
    """One reply being written: numbered events that any client can read from any point."""

    def __init__(self, message: db.Row) -> None:
        self.id, self.body, self.cards = (
            message["id"],
            message["text"],
            {c["key"]: c for c in message["cards"]},
        )
        self.events: list[dict[str, Any]] = []
        self.wake = asyncio.Event()
        self.task: asyncio.Task[None] | None = None
        self.done = False
        self.model, self.saved_at = "", 0.0
        # While continuing: the first words are held until it is clear that nothing is repeated.
        self.hold: str | None = None

    def emit(self, **event: Any) -> None:
        self.events.append({"seq": len(self.events) + 1, **event})
        self.wake.set()
        self.wake = asyncio.Event()

    def text(self, piece: str) -> None:
        if self.hold is not None:
            self.hold += piece
            if len(self.hold) < 160:
                return
            piece = self.release()
        self._add(piece)

    def release(self) -> str:
        held, self.hold = self.hold or "", None
        return without_repeat(self.body, held)

    def _add(self, piece: str) -> None:
        if not piece:
            return
        self.body += piece
        self.emit(type="text", text=piece)
        if time.monotonic() - self.saved_at > 1:
            self.saved_at = time.monotonic()
            db.update("messages", self.id, text=self.body)

    def flush(self) -> None:
        if self.hold is not None:
            self._add(self.release())

    def card(self, key: str, card: dict[str, Any]) -> None:
        self.flush()
        self.cards[key] = {**card, "key": key}
        db.update("messages", self.id, cards=list(self.cards.values()), text=self.body)
        self.emit(type="card", card=self.cards[key])

    def calls(self, calls: list[dict[str, Any]]) -> None:
        self.model = calls[-1]["model"]
        total = usage.of_message(self.id)
        self.emit(type="cost", tokens=total["tokens"], cost_nano=total["cost_nano"], model=self.model)


live: dict[str, Live] = {}


def without_repeat(before: str, after: str) -> str:
    """Drops the start of `after` that repeats the end of `before`."""
    start = after.lstrip()
    for n in range(min(len(before), len(start), 400), 11, -1):
        if before.endswith(start[:n]):
            return start[n:]
    return after


def public(r: db.Row) -> db.Row:
    return {
        **r, "cards": json.loads(r["cards"]), "files": json.loads(r["files"]), "extra": json.loads(r["extra"]),
        "error": json.loads(r["error"]) if r["error"] else None, "resumed": bool(r["resumed"]),
    }  # fmt: skip


def load(message_id: str) -> db.Row:
    row = db.one("SELECT * FROM messages WHERE id=?", message_id)
    if not row:
        raise not_found("message")
    return public(row)


def _chat(chat_id: str) -> db.Row:
    row = db.one("SELECT * FROM chats WHERE id=? AND deleted_at IS NULL", chat_id)
    if not row:
        raise not_found("chat")
    return row


def _done(cards: list[dict[str, Any]]) -> str:
    done = [
        f"{c['title']} ({c['text']})" if c["text"] else c["title"] for c in cards if c["status"] == "done"
    ]
    return "[Already done with tools: " + "; ".join(done) + "]" if done else ""


async def _file_text(upload_id: str, ctx: gateway.Ctx) -> str:
    row = db.one("SELECT * FROM uploads WHERE id=?", upload_id)
    if not row or not row["path"]:
        return ""
    try:
        body = await asyncio.to_thread(extract.text, Path(row["path"]), 100_000)
    except Exception:
        return f"(The file {row['name']} could not be read.)"
    return agent.outside(body, row["name"], ctx)


async def history(chat_id: str, until: str, ctx: gateway.Ctx) -> list[BaseMessage]:
    rows = db.rows("SELECT * FROM messages WHERE chat_id=? AND rowid<=(SELECT rowid FROM messages WHERE id=?) ORDER BY rowid DESC LIMIT ?", chat_id, until, HISTORY)  # fmt: skip
    out: list[BaseMessage] = []
    for m in map(public, reversed(rows)):
        if m["role"] == "user":
            parts = [m["text"], *[await _file_text(f["id"], ctx) for f in m["files"]]]
            out.append(HumanMessage("\n\n".join(p for p in parts if p)))
        elif text := "\n\n".join(filter(None, [m["text"].rstrip(), _done(m["cards"])])):
            out.append(AIMessage(text))
    while out and isinstance(out[0], AIMessage):
        out.pop(0)
    return out


# Features add text to the system prompt here (what Lumi remembers): (question, assistant) -> text.
context: list[Any] = []


async def _write(m: db.Row, going_on: bool) -> None:
    """The background task behind one reply."""
    box = live[m["id"]]
    status, error = "finished", None
    try:
        who = assistants.load(m["assistant"])
        ctx = gateway.Ctx("chat", who["name"], m["chat_id"], message_id=m["id"], model=who["model"])
        messages = await history(m["chat_id"], m["id"], ctx)
        if going_on:
            messages.append(HumanMessage(CONTINUE))
        question = next(
            (
                gateway.text_of(x)
                for x in reversed(messages[: -1 if going_on else None])
                if isinstance(x, HumanMessage)
            ),
            "",
        )
        more = [t for add in context if (t := await asyncio.to_thread(add, question, who["name"]))]
        ctx.asked = question.split("<outside", 1)[0].strip()
        await agent.run(
            [agent.system(who["name"], who["instructions"], more), *messages],
            assistants.tools_of(who),
            ctx,
            box,
            pii.Masker(m["chat_id"]),
        )
        box.flush()
        if not box.body.strip() and not box.cards:
            status, error = "failed", {"message": "The model sent an empty answer.", "hint": "Try again."}
    except asyncio.CancelledError:
        box.flush()
        status = "stopped"
    except gateway.Dropped as e:
        box.flush()
        status, error = "dropped", {"message": str(e), "hint": ""}
    except ApiError as e:
        box.flush()
        # Text that was already there before "continue" is never thrown away.
        status = "dropped" if box.body else "failed"
        error = {"code": e.code, "message": e.message, "hint": e.hint, **e.extra}
    except Exception as e:
        log.exception("A reply failed")
        status, error = (
            "dropped" if box.body else "failed",
            {"message": "Something went wrong inside the backend.", "hint": type(e).__name__},
        )
    for c in box.cards.values():
        if c["status"] in ("running", "waiting"):
            c.update(status="failed", text="Stopped before it finished")
    total = usage.of_message(m["id"])
    model = box.model or (total["tries"][-1]["model"] if total["tries"] else "")
    db.update(
        "messages", m["id"], text=box.body, status=status, error=json.dumps(error) if error else None, cards=list(box.cards.values()),
        model=model, tokens=total["tokens"], cost_nano=total["cost_nano"], finished_at=clock.iso(),
    )  # fmt: skip
    db.update("chats", m["chat_id"], updated_at=clock.iso())
    db.bump("chats")
    box.done = True
    box.emit(type="end", message=load(m["id"]))
    for hook in finished:
        hook(load(m["id"]))
    asyncio.get_running_loop().call_later(120, live.pop, m["id"], None)


# Features that want to know about a finished reply (runs, memory).
finished: list[Any] = []


def _launch(message_id: str, going_on: bool = False) -> db.Row:
    m = load(message_id)
    box = live[message_id] = Live(m)
    box.hold = "" if going_on else None
    box.task = asyncio.create_task(_write(m, going_on))
    return m


def _busy(chat_id: str) -> None:
    if db.one("SELECT 1 FROM messages WHERE chat_id=? AND status='streaming'", chat_id):
        raise ApiError(
            409, "busy", "Lumi is still answering in this chat.", "Wait for the reply, or stop it."
        )


# ---- routes ----
class ChatIn(BaseModel):
    assistant: str = "personal"


class ChatEdit(BaseModel):
    title: str = Field(min_length=1, max_length=120)


class FileRef(BaseModel):
    id: str
    name: str


class MessageIn(BaseModel):
    text: str = Field(min_length=1, max_length=200_000)
    files: list[FileRef] = Field(default_factory=list, max_length=10)
    assistant: str | None = None


@router.get("/chats")
def list_chats(q: str = "", size: int = Query(50, ge=1, le=200)) -> dict[str, Any]:
    where = "deleted_at IS NULL AND title LIKE ? ESCAPE '\\'"
    return {
        "items": db.rows(
            f"SELECT * FROM chats WHERE {where} ORDER BY updated_at DESC LIMIT ?", like(q.strip()), size
        )
    }


@router.post("/chats", status_code=201)
def create_chat(data: ChatIn) -> db.Row:
    assistants.load(data.assistant)
    chat_id, now = db.new_id("c"), clock.iso()
    db.insert("chats", id=chat_id, title="New chat", assistant=data.assistant, created_at=now, updated_at=now)
    db.bump("chats")
    return _chat(chat_id)


@router.get("/chats/{chat_id}")
def read_chat(chat_id: str) -> dict[str, Any]:
    return {
        **_chat(chat_id),
        "messages": [
            public(r) for r in db.rows("SELECT * FROM messages WHERE chat_id=? ORDER BY rowid", chat_id)
        ],
    }


@router.put("/chats/{chat_id}")
def rename_chat(chat_id: str, data: ChatEdit) -> db.Row:
    _chat(chat_id)
    db.update("chats", chat_id, title=data.title)
    db.bump("chats")
    return _chat(chat_id)


@router.delete("/chats/{chat_id}")
def delete_chat(chat_id: str) -> dict[str, bool]:
    _chat(chat_id)
    for m in db.rows("SELECT id FROM messages WHERE chat_id=? AND status='streaming'", chat_id):
        if (box := live.get(m["id"])) and box.task:
            box.task.cancel()
    db.update("chats", chat_id, deleted_at=clock.iso())
    db.bump("chats")
    return {"ok": True}


@router.post("/chats/{chat_id}/messages", status_code=201)
async def send(chat_id: str, data: MessageIn) -> dict[str, Any]:
    chat = _chat(chat_id)
    _busy(chat_id)
    assistant = data.assistant or chat["assistant"]
    assistants.usable(assistant)
    now, mine, reply = clock.iso(), db.new_id("g"), db.new_id("g")
    with db.tx():
        db.insert(
            "messages",
            id=mine,
            chat_id=chat_id,
            role="user",
            text=data.text,
            status="finished",
            files=[f.model_dump() for f in data.files],
            at=now,
        )
        db.insert(
            "messages",
            id=reply,
            chat_id=chat_id,
            role="assistant",
            status="streaming",
            assistant=assistant,
            at=now,
        )
        title = " ".join(data.text.split())[:60] if chat["title"] == "New chat" else chat["title"]
        db.update("chats", chat_id, title=title, assistant=assistant, updated_at=now)
        db.bump("chats")
    return {"message": load(mine), "reply": _launch(reply)}


@router.get("/replies/{message_id}")
def read_reply(message_id: str) -> dict[str, Any]:
    m = load(message_id)
    return {**m, **usage.of_message(message_id)}


@router.get("/replies/{message_id}/stream")
async def read_stream(message_id: str, after: int = Query(0, ge=0)) -> StreamingResponse:
    message = load(message_id)

    async def events() -> AsyncIterator[str]:
        box, seen = live.get(message_id), after
        if box is None:
            yield f"data: {json.dumps({'seq': seen + 1, 'type': 'end', 'message': message})}\n\n"
            return
        while True:
            wake = box.wake
            while seen < len(box.events):
                event = box.events[seen]
                seen += 1
                yield f"data: {json.dumps(event)}\n\n"
            if box.done:
                return
            try:
                await asyncio.wait_for(wake.wait(), 5)
            except TimeoutError:
                # Tells the client that the backend is alive while the model thinks.
                yield ": still here\n\n"

    return StreamingResponse(events(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})


@router.post("/replies/{message_id}/stop")
async def stop(message_id: str) -> db.Row:
    box = live.get(message_id)
    if box and box.task and not box.done:
        box.task.cancel()
        await asyncio.gather(box.task, return_exceptions=True)
    m = load(message_id)
    if m["status"] == "streaming":  # nothing is writing it any more
        db.update("messages", message_id, status="stopped", finished_at=clock.iso())
    return load(message_id)


def _again(message_id: str, **values: Any) -> db.Row:
    m = load(message_id)
    if m["role"] != "assistant":
        raise not_found("reply")
    _busy(m["chat_id"])
    db.update("messages", message_id, status="streaming", error=None, finished_at=None, **values)
    return m


@router.post("/replies/{message_id}/continue")
async def go_on(message_id: str) -> db.Row:
    """Carries on in the same message. Text that is already there is not written again."""
    m = _again(message_id, resumed=1)
    return _launch(message_id, going_on=bool(m["text"].strip()))


@router.post("/replies/{message_id}/retry")
async def retry(message_id: str) -> db.Row:
    """Starts the reply again. Actions that were already done stay listed, so they are not done twice."""
    m = load(message_id)
    kept = [c for c in m["cards"] if c["status"] == "done"]
    _again(message_id, text="", resumed=0, cards=kept)
    return _launch(message_id)


def recover() -> None:
    """Replies that were being written when Lumi closed are incomplete, never finished."""
    error = json.dumps({"message": "Lumi was closed while this reply was written.", "hint": ""})
    db.run("UPDATE messages SET status='dropped', error=? WHERE status='streaming'", error)


async def shutdown() -> None:
    tasks = [b.task for b in live.values() if b.task and not b.done]
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    live.clear()
