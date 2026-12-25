"""Outside tools: programs or servers that speak MCP. They are strangers, so by default every call asks first."""

from __future__ import annotations

import asyncio
import json
import re
import shlex
import sys
from typing import Any, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter
from langchain_mcp_adapters.sessions import create_session
from pydantic import BaseModel, Field

from .. import clock, config, db
from ..ai import injection, tools
from ..ai.gateway import Ctx
from ..errors import ApiError, invalid, not_found
from . import audit, rules

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS servers(
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, target TEXT NOT NULL, mode TEXT NOT NULL, tools TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1, error TEXT NOT NULL DEFAULT '', checked_at TEXT NOT NULL, added_at TEXT NOT NULL);
"""
START, CALL = 30, 60


def _split(line: str) -> list[str]:
    return [
        p[1:-1] if len(p) > 1 and p[0] == p[-1] and p[0] in "\"'" else p
        for p in shlex.split(line, posix=False)
    ]


def _connection(target: str) -> dict[str, Any]:
    if target.lower().startswith(("http://", "https://")):
        return {"transport": "streamable_http", "url": target}
    command, *args = _split(target)
    # The program gets none of Lumi's own settings: MCP passes only a few harmless variables on.
    return {
        "transport": "stdio",
        "command": sys.executable if command in ("python", "python3") else command,
        "args": args,
        "cwd": str(config.ROOT),
    }


async def _list(target: str) -> list[dict[str, Any]]:
    async def ask() -> list[dict[str, Any]]:
        async with create_session(_connection(target)) as session:
            await session.initialize()
            found = (await session.list_tools()).tools
        return [
            {"name": t.name, "description": (t.description or t.name)[:1000], "input": t.inputSchema,
             "read_only": bool(t.annotations and t.annotations.readOnlyHint)}
            for t in found[:50]
        ]  # fmt: skip

    try:
        return await asyncio.wait_for(ask(), START)
    except TimeoutError:
        raise ApiError(
            400,
            "no_answer",
            f"The tool server did not answer within {START} s.",
            "Check the command or the address.",
        ) from None
    except Exception as e:
        raise ApiError(
            400,
            "no_server",
            f"The tool server could not be started ({_first(e)}).",
            "Check the command or the address.",
        ) from None


def _first(e: BaseException) -> str:
    while isinstance(e, BaseExceptionGroup):
        e = e.exceptions[0]
    return (str(e) or type(e).__name__).splitlines()[0][:200]


async def _call(row: db.Row, name: str, args: dict[str, Any]) -> str:
    async def ask() -> Any:
        async with create_session(_connection(row["target"])) as session:
            await session.initialize()
            return await session.call_tool(name, args)

    try:
        got = await asyncio.wait_for(ask(), CALL)
    except TimeoutError:
        raise ValueError(f"{row['name']} did not answer within {CALL} s") from None
    except Exception as e:
        raise ValueError(f"{row['name']} could not be reached: {_first(e)}") from None
    text = "\n".join(c.text for c in got.content if c.type == "text")[:100_000]
    if got.isError:
        raise ValueError(f"{row['name']} said: {text[:500]}")
    return text or "(no text)"


def _tool(row: db.Row, t: dict[str, Any]) -> tools.Tool:
    async def call(args: BaseModel, ctx: Ctx) -> tools.Result:
        return tools.Result(await _call(row, t["name"], tools.fit(t["input"], args)))

    label = t["name"].replace("_", " ").replace("-", " ").capitalize()
    # Whether a tool only reads is the server's own claim. It counts only when the user chose to trust it.
    kind: tools.Kind = "read" if row["mode"] == "read" else "send"
    name = re.sub(r"\W", "_", f"mcp_{row['name'].lower()}_{t['name']}")[:64]
    about = injection.clean(t["description"])[0]
    return tools.Tool(
        name,
        label,
        kind,
        "tools",
        "plug",
        about,
        tools.Free,
        call,
        lambda _: f"{label} ({row['name']})",
        outside=True,
        schema=t["input"],
    )


def _open(row: db.Row) -> list[dict[str, Any]]:
    return [t for t in json.loads(row["tools"]) if row["mode"] != "read" or t["read_only"]]


@tools.extra.append
def _tools() -> dict[str, tools.Tool]:
    made = [_tool(r, t) for r in db.rows("SELECT * FROM servers WHERE enabled=1") for t in _open(r)]
    return {t.name: t for t in made}


# ---- routes ----
class ServerIn(BaseModel):
    name: str = Field(min_length=2, max_length=40)
    target: str = Field(min_length=3, max_length=1000)
    mode: Literal["ask", "read"] = "ask"


class ServerEdit(BaseModel):
    mode: Literal["ask", "read"]
    enabled: bool


def _load(server_id: str) -> db.Row:
    row = db.one("SELECT * FROM servers WHERE id=?", server_id)
    if not row:
        raise not_found("tool server")
    return row


def _public(row: db.Row) -> dict[str, Any]:
    use = [_tool(row, t) for t in _open(row)]
    verdicts = [rules.decide("Personal assistant", t.kind, "tools", [t.say(None)]) for t in use]
    decision = max((v.decision for v in verdicts), key=lambda d: rules.STRICT[d], default="allow")
    return {
        **{k: row[k] for k in ("id", "name", "target", "mode", "error", "checked_at")}, "enabled": bool(row["enabled"]), "remote": row["target"].startswith("http"),
        "tools": [{"name": t["name"], "description": t["description"], "read_only": t["read_only"]} for t in json.loads(row["tools"])], "usable": len(use),
        "decision": decision, "blocked_by": next((v.rule for v in verdicts if v.decision == "block"), ""),
    }  # fmt: skip


@router.get("/servers")
def list_servers() -> dict[str, Any]:
    folder = config.ROOT / "examples" / "mcp"
    offered = (
        [
            {"name": p.stem.replace("_", " ").capitalize(), "target": f'python "{p}"'}
            for p in sorted(folder.glob("*.py"))
        ]
        if folder.is_dir()
        else []
    )
    items = [_public(r) for r in db.rows("SELECT * FROM servers ORDER BY added_at")]
    return {
        "items": items,
        "examples": [e for e in offered if e["target"] not in {i["target"] for i in items}],
    }


@router.post("/servers", status_code=201)
async def add_server(data: ServerIn) -> dict[str, Any]:
    name, target = " ".join(data.name.split()), data.target.strip()
    if db.one("SELECT 1 FROM servers WHERE name=?", name):
        raise invalid("name", "Another tool server has this name")
    if "${" in target:
        raise invalid("target", "Variables are not filled in here. Write the value itself")
    if "://" in target:
        url = urlsplit(target)
        if url.scheme not in ("http", "https") or not url.hostname or url.username:
            raise invalid(
                "target", "Enter an address that starts with http:// or https://, without a password in it"
            )
        if url.scheme == "http" and url.hostname not in ("127.0.0.1", "localhost", "::1"):
            raise invalid("target", "An address outside this computer needs https://")
    try:
        found = await _list(target)
    except ApiError as e:
        audit.write("You", f"Connect tool server {name}", "Failed", detail=e.message)
        raise invalid("target", e.message) from None
    server_id, now = db.new_id("x"), clock.iso()
    db.insert(
        "servers",
        id=server_id,
        name=name,
        target=target,
        mode=data.mode,
        tools=found,
        checked_at=now,
        added_at=now,
    )
    db.bump("assistants")
    audit.write(
        "You",
        f"Connect tool server {name}",
        "Allowed",
        detail=f"{len(found)} tools; {target}",
        link="/assistants",
    )
    return _public(_load(server_id))


@router.put("/servers/{server_id}")
def edit_server(server_id: str, data: ServerEdit) -> dict[str, Any]:
    row = _load(server_id)
    db.update("servers", server_id, mode=data.mode, enabled=data.enabled)
    db.bump("assistants")
    state = "on" if data.enabled else "off"
    audit.write(
        "You",
        f"Change tool server {row['name']}",
        "Allowed",
        detail=f"Switched {state}, {'read only' if data.mode == 'read' else 'asks first'}",
        link="/assistants",
    )
    return _public(_load(server_id))


@router.post("/servers/{server_id}/refresh")
async def refresh_server(server_id: str) -> dict[str, Any]:
    """Reads the tool list again. Tools never change on their own behind the user's back."""
    row = _load(server_id)
    try:
        db.update("servers", server_id, tools=await _list(row["target"]), error="", checked_at=clock.iso())
    except ApiError as e:
        db.update("servers", server_id, error=e.message, checked_at=clock.iso())
    db.bump("assistants")
    return _public(_load(server_id))


@router.delete("/servers/{server_id}")
def remove_server(server_id: str) -> dict[str, bool]:
    row = _load(server_id)
    db.run("DELETE FROM servers WHERE id=?", server_id)
    db.bump("assistants")
    audit.write("You", f"Disconnect tool server {row['name']}", "Allowed")
    return {"ok": True}
