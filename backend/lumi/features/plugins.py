"""Plug-ins: small Python programs the user adds. Each runs in its own process, inside its own folder, without network."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import shutil
import sys
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field, ValidationError

from .. import clock, config, db
from ..ai import injection, tools
from ..ai.gateway import Ctx
from ..errors import ApiError, invalid, not_found
from . import audit, files, rules

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS plugins(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, version TEXT NOT NULL, manifest TEXT NOT NULL, seal TEXT NOT NULL,
  source TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, added_at TEXT NOT NULL);
"""
GUARD = Path(__file__).parent.parent / "plugin_guard.py"
LIMIT = 30
LARGEST = 20 * 1024 * 1024


class PluginTool(BaseModel):
    name: str = Field(pattern=r"^[a-z][a-z0-9_]{1,40}$")
    label: str = Field(min_length=2, max_length=60)
    description: str = Field(min_length=5, max_length=1000)
    input: dict[str, Any] = Field(default_factory=lambda: {"type": "object", "properties": {}})
    kind: Literal["read", "create", "change"] = "read"


class Manifest(BaseModel):
    id: str = Field(pattern=r"^[a-z][a-z0-9-]{1,30}$")
    name: str = Field(min_length=2, max_length=60)
    description: str = Field(max_length=300)
    version: str = Field("1.0", max_length=20)
    tools: list[PluginTool] = Field(min_length=1, max_length=20)


def home() -> Path:
    return config.current.data_dir / "plugins"


def _files(folder: Path) -> list[Path]:
    """Everything the plug-in brought. What it writes itself, in `data`, is not part of it."""
    return sorted(
        p
        for p in folder.rglob("*")
        if p.is_file() and not {"data", "__pycache__"} & set(p.relative_to(folder).parts)
    )


def _seal(folder: Path) -> str:
    h = hashlib.sha256()
    for p in _files(folder):
        h.update(p.relative_to(folder).as_posix().encode() + b"\0" + p.read_bytes() + b"\0")
    return h.hexdigest()


def _read(path: str) -> tuple[Path, Manifest]:
    if not path.strip() or not Path(path.strip()).is_absolute():
        raise invalid("path", "Enter the full path of the plug-in's folder")
    examples = config.ROOT / "examples" / "plugins"
    folder = Path(os.path.realpath(path.strip()))
    if not folder.is_relative_to(examples):
        folder = files.allowed(folder)
    if not (folder / "plugin.json").is_file() or not (folder / "main.py").is_file():
        raise invalid("path", "This folder has no plugin.json and main.py")
    found = [p for p in folder.rglob("*") if not {"data", "__pycache__"} & set(p.relative_to(folder).parts)]
    if (
        any(p.is_symlink() for p in found)
        or len(found) > 500
        or sum(p.stat().st_size for p in found if p.is_file()) > LARGEST
    ):
        raise invalid("path", "A plug-in may have 500 files and 20 MB at most, and no links")
    try:
        return folder, Manifest.model_validate_json((folder / "plugin.json").read_text("utf-8"))
    except (ValidationError, ValueError, UnicodeDecodeError) as e:
        where = ".".join(map(str, e.errors()[0]["loc"])) if isinstance(e, ValidationError) else ""
        raise invalid("path", f"plugin.json is not valid{f' at “{where}”' if where else ''}") from None


def _slug(plugin_id: str) -> str:
    return "plug_" + re.sub(r"\W", "_", plugin_id)


async def run(row: db.Row, tool: PluginTool, args: dict[str, Any]) -> str:
    folder = home() / row["id"]
    if not folder.is_dir() or await asyncio.to_thread(_seal, folder) != row["seal"]:
        raise ValueError(f"The files of {row['name']} changed after you added it. Remove it and add it again")
    keep = {k: os.environ[k] for k in ("SYSTEMROOT", "SystemRoot", "LANG") if k in os.environ}
    p = await asyncio.create_subprocess_exec(
        sys.executable, "-I", "-S", "-X", "utf8", str(GUARD), str(folder), tool.name, cwd=folder, env=keep,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        creationflags=0x08000000 if sys.platform == "win32" else 0,  # no black window
    )  # fmt: skip
    try:
        out, _ = await asyncio.wait_for(p.communicate(json.dumps(args).encode()), LIMIT)
    except TimeoutError:
        raise ValueError(f"The plug-in did not finish within {LIMIT} s") from None
    finally:
        if p.returncode is None:
            p.kill()
            await p.wait()
    try:
        answer = json.loads(out.decode("utf-8").rsplit("\n", 1)[-1])
    except ValueError:
        raise ValueError("The plug-in stopped without an answer") from None
    if not answer["ok"]:
        raise ValueError(f"The plug-in failed: {answer['text']}")
    return answer["text"]


def _tool(row: db.Row, t: PluginTool) -> tools.Tool:
    async def call(args: BaseModel, ctx: Ctx) -> tools.Result:
        return tools.Result(await run(row, t, tools.fit(t.input, args)))

    about = injection.clean(t.description)[0]
    return tools.Tool(f"{_slug(row['id'])}_{t.name}", t.label, t.kind, "tools", "puzzle", about, tools.Free, call,
                      lambda _: f"{t.label} ({row['name']})", outside=True, schema=t.input)  # fmt: skip


@tools.extra.append
def _tools() -> dict[str, tools.Tool]:
    out = {}
    for row in db.rows("SELECT * FROM plugins WHERE enabled=1"):
        for t in Manifest.model_validate_json(row["manifest"]).tools:
            made = _tool(row, t)
            out[made.name] = made
    return out


# ---- routes ----
class Source(BaseModel):
    path: str


class Switch(BaseModel):
    enabled: bool


def _permissions(m: Manifest) -> list[str]:
    changes = [t.label for t in m.tools if t.kind != "read"]
    return [
        "No network",
        "Only its own folder",
        "No other programs",
        f"Can change its own data: {', '.join(changes)}" if changes else "Read only",
    ]


def _public(row: db.Row) -> dict[str, Any]:
    m = Manifest.model_validate_json(row["manifest"])
    verdicts = [
        rules.decide("Personal assistant", t.kind, "tools", [f"{t.label} ({row['name']})"]) for t in m.tools
    ]
    return {
        **{k: row[k] for k in ("id", "name", "description", "version", "source", "added_at")}, "enabled": bool(row["enabled"]), "folder": str(home() / row["id"]),
        "tools": [{"name": f"{_slug(row['id'])}_{t.name}", "label": t.label, "kind": t.kind} for t in m.tools], "permissions": _permissions(m),
        "blocked_by": next((v.rule for v in verdicts if v.decision == "block"), ""),
    }  # fmt: skip


@router.get("/plugins")
def list_plugins() -> dict[str, Any]:
    examples = config.ROOT / "examples" / "plugins"
    have = {r["id"] for r in db.rows("SELECT id FROM plugins")}
    offered = (
        [str(p.parent) for p in sorted(examples.glob("*/plugin.json")) if p.parent.name not in have]
        if examples.is_dir()
        else []
    )
    return {
        "items": [_public(r) for r in db.rows("SELECT * FROM plugins ORDER BY added_at")],
        "examples": offered,
    }


@router.post("/plugins/check")
def check_plugin(data: Source) -> dict[str, Any]:
    """What a plug-in brings and may do, before it is added."""
    folder, m = _read(data.path)
    old = db.one("SELECT version FROM plugins WHERE id=?", m.id)
    return {"path": str(folder), "name": m.name, "description": m.description, "version": m.version, "files": len(_files(folder)), "permissions": _permissions(m),
            "tools": [{"label": t.label, "description": t.description, "kind": t.kind} for t in m.tools], "replaces": old["version"] if old else ""}  # fmt: skip


@router.post("/plugins", status_code=201)
def add_plugin(data: Source) -> dict[str, Any]:
    folder, m = _read(data.path)
    target = home() / m.id
    fresh = home() / f".{m.id}.new"
    shutil.rmtree(fresh, ignore_errors=True)
    shutil.copytree(folder, fresh, ignore=shutil.ignore_patterns("data", "__pycache__"))
    if (target / "data").is_dir():  # a new version keeps what the old one stored
        shutil.copytree(target / "data", fresh / "data")
    shutil.rmtree(target, ignore_errors=True)
    fresh.rename(target)
    db.run("DELETE FROM plugins WHERE id=?", m.id)
    db.insert(
        "plugins",
        id=m.id,
        name=m.name,
        description=m.description,
        version=m.version,
        manifest=m.model_dump_json(),
        seal=_seal(target),
        source=str(folder),
        added_at=clock.iso(),
    )
    db.bump("assistants")
    audit.write(
        "You",
        f"Add plug-in {m.name} {m.version}",
        "Allowed",
        detail="; ".join(_permissions(m)),
        link="/assistants",
    )
    return _public(_load(m.id))


def _load(plugin_id: str) -> db.Row:
    row = db.one("SELECT * FROM plugins WHERE id=?", plugin_id)
    if not row:
        raise not_found("plug-in")
    return row


@router.put("/plugins/{plugin_id}")
def switch_plugin(plugin_id: str, data: Switch) -> dict[str, Any]:
    row = _load(plugin_id)
    db.update("plugins", plugin_id, enabled=data.enabled)
    db.bump("assistants")
    audit.write(
        "You",
        f"Switch {'on' if data.enabled else 'off'} plug-in {row['name']}",
        "Allowed",
        link="/assistants",
    )
    return _public(_load(plugin_id))


@router.delete("/plugins/{plugin_id}")
def remove_plugin(plugin_id: str) -> dict[str, bool]:
    row = _load(plugin_id)
    db.run("DELETE FROM plugins WHERE id=?", plugin_id)
    if re.fullmatch(r"[a-z][a-z0-9-]+", plugin_id):
        shutil.rmtree(home() / plugin_id, ignore_errors=True)
    db.bump("assistants")
    audit.write("You", f"Remove plug-in {row['name']}", "Allowed")
    return {"ok": True}


class Try(BaseModel):
    tool: str
    args: dict[str, Any] = {}


@router.post("/plugins/{plugin_id}/try")
async def try_plugin(plugin_id: str, data: Try) -> dict[str, str]:
    row = _load(plugin_id)
    found = next(
        (
            t
            for t in Manifest.model_validate_json(row["manifest"]).tools
            if f"{_slug(plugin_id)}_{t.name}" == data.tool
        ),
        None,
    )
    if not found:
        raise not_found("tool")
    try:
        return {"text": await run(row, found, tools.fit(found.input, tools.Free(**data.args)))}
    except ValueError as e:
        raise ApiError(400, "plugin_failed", str(e), "Check the input, or remove the plug-in.") from None
