"""Workflows: saved in versions, checked, simulated, and started by the user, the clock, files, mails, events or each other."""

from __future__ import annotations

import asyncio
import fnmatch
import json
import logging
from datetime import timedelta
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import clock, db
from ..errors import ApiError, conflict, invalid, not_found
from ..flows import engine  # noqa: F401 - registers the job that runs workflows
from ..flows.graph import GIVES, Graph, Step, Trigger, as_text, check, trigger_words
from . import alerts, audit, calendar, emails, files, jobs, reminders, runs

log = logging.getLogger("lumi")
router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS workflows(
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, version INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workflow_versions(
  workflow_id TEXT NOT NULL, n INTEGER NOT NULL, note TEXT NOT NULL, graph TEXT NOT NULL, at TEXT NOT NULL, simulated INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(workflow_id, n));
CREATE TABLE IF NOT EXISTS workflow_undo(
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, step TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL, title TEXT NOT NULL,
  at TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS workflow_triggers(
  workflow_id TEXT NOT NULL, trigger_id TEXT NOT NULL, next_at TEXT, seen TEXT NOT NULL DEFAULT '', PRIMARY KEY(workflow_id, trigger_id));
"""
MOST_PER_HOUR = 30
LONGEST_CHAIN = 5


# ---- versions ----
def _load(workflow_id: str) -> db.Row:
    row = db.one("SELECT * FROM workflows WHERE id=?", workflow_id)
    if not row:
        raise not_found("workflow")
    return row


def _version(workflow_id: str, n: int) -> db.Row:
    row = db.one("SELECT * FROM workflow_versions WHERE workflow_id=? AND n=?", workflow_id, n)
    if not row:
        raise not_found("version")
    return row


def graph_of(row: db.Row, n: int = 0) -> Graph:
    return Graph.model_validate_json(_version(row["id"], n or row["version"])["graph"])


def _triggers(g: Graph) -> list[Trigger]:
    return [t for s in g.steps if s.type == "trigger" for t in s.triggers]


def _save(workflow_id: str, g: Graph, n: int, note: str) -> None:
    now = clock.iso()
    db.insert("workflow_versions", workflow_id=workflow_id, n=n, note=note, graph=g.model_dump_json(), at=now)
    db.update("workflows", workflow_id, version=n, updated_at=now)
    arm(workflow_id)
    db.bump("workflows")


def public(row: db.Row) -> dict[str, Any]:
    g = graph_of(row)
    last = db.one(
        "SELECT id, status, started_at FROM runs WHERE kind='workflow' AND json_extract(input,'$.workflow')=? ORDER BY id DESC LIMIT 1",
        row["id"],
    )
    due = db.scalar("SELECT MIN(next_at) FROM workflow_triggers WHERE workflow_id=?", row["id"])
    return {
        **row, "enabled": bool(row["enabled"]), "steps": len(g.steps), "starts": [trigger_words(t) for t in _triggers(g) if t.on], "problems": len(check(g, row["id"])),
        "last_run": last, "next_at": due if row["enabled"] else None,
    }  # fmt: skip


def detail(workflow_id: str) -> dict[str, Any]:
    row = _load(workflow_id)
    g = graph_of(row)
    return {
        **public(row),
        "graph": g.model_dump(mode="json"),
        "issues": check(g, workflow_id),
        "simulated": bool(_version(workflow_id, row["version"])["simulated"]),
    }


# ---- what starts a workflow ----
def arm(workflow_id: str) -> None:
    """Gets the triggers of the newest version ready. Things that are there already do not count as new."""
    row = _load(workflow_id)
    db.run("DELETE FROM workflow_triggers WHERE workflow_id=?", workflow_id)
    if not row["enabled"]:
        return
    g = graph_of(row)
    if check(g, workflow_id):
        db.update("workflows", workflow_id, enabled=0)
        return
    for t in _triggers(g):
        if t.on:
            db.insert(
                "workflow_triggers",
                workflow_id=workflow_id,
                trigger_id=t.id,
                next_at=_next(t),
                seen=json.dumps(_look(t)),
            )


def _next(t: Trigger) -> str | None:
    if t.kind != "schedule":
        return None
    row = {
        "start_local": t.start_local,
        "tz": t.tz or calendar.user_zone(),
        "repeat": t.repeat.model_dump_json() if t.repeat else None,
    }
    at = reminders._next(row, clock.now())
    return clock.iso(at) if at else None


def _look(t: Trigger) -> Any:
    """What is there now, to see later what is new."""
    if t.kind == "file":
        out: dict[str, list[int]] = {}
        if not files.folder_of(t.folder):
            return out
        for p in Path(t.folder).rglob("*"):
            if len(out) >= 5000:
                break
            try:
                if (
                    p.is_file()
                    and not p.is_symlink()
                    and fnmatch.fnmatch(p.name.lower(), (t.pattern or "*").lower())
                ):
                    out[str(p)] = [(s := p.stat()).st_mtime_ns, s.st_size]
            except OSError:
                continue
        return out
    if t.kind == "inbox":
        return [m["id"] for m in emails.mails()]
    if t.kind == "event":
        return clock.iso()
    return ""


def _news(t: Trigger, seen: Any) -> tuple[Any, list[tuple[str, dict[str, str]]]]:
    """(what is there now, [(why it starts, values)])."""
    if t.kind == "file":
        now = _look(t)
        changed = [p for p, stamp in now.items() if seen.get(p) != stamp]
        # A file that is still being written is left for the next look.
        calm = [p for p in changed if clock.now().timestamp() - now[p][0] / 1e9 > 1.5]
        for p in set(changed) - set(calm):
            now[p] = seen.get(p) or [0, 0]
        return now, [(f"{Path(p).name} changed", {"file": p}) for p in calm]
    if t.kind == "inbox":
        all_ = emails.mails()
        fresh = [m for m in all_ if m["id"] not in set(seen) and t.title.lower() in m["subject"].lower()]
        return [m["id"] for m in all_], [
            (
                f"Mail from {m['name']}",
                {"mail_from": m["address"], "mail_subject": m["subject"], "mail_text": m["body"][:20_000]},
            )
            for m in fresh[::-1]
        ]
    if t.kind == "event":
        last, now_ = clock.parse(seen), clock.now()
        last = max(last, now_ - timedelta(days=1))  # after a long pause, old meetings are old news
        out = []
        for o in calendar.between(last - timedelta(days=2), now_ + timedelta(days=1)):
            at = clock.parse(o["start"] if t.when == "starts" else o["end"])
            if last < at <= now_ and t.title.strip().lower() in o["title"].lower():
                out.append(
                    (
                        f"“{o['title']}” {'started' if t.when == 'starts' else 'ended'}",
                        {
                            "event_title": o["title"],
                            "event_place": o["location"],
                            "event_people": ", ".join(o["people"]),
                        },
                    )
                )
        return clock.iso(now_), out
    return seen, []


def tick() -> int:
    """Looks at every armed trigger once. Returns how many runs it started."""
    started = 0
    for row in db.rows("SELECT * FROM workflows WHERE enabled=1"):
        known = {t.id: t for t in _triggers(graph_of(row))}
        for state in db.rows("SELECT * FROM workflow_triggers WHERE workflow_id=?", row["id"]):
            t = known.get(state["trigger_id"])
            if not t or not t.on:
                continue
            where = "UPDATE workflow_triggers SET {}=? WHERE workflow_id=? AND trigger_id=?"
            if t.kind == "schedule":
                if state["next_at"] and state["next_at"] <= clock.iso():
                    late = clock.now() - clock.parse(state["next_at"]) > timedelta(minutes=2)
                    # Missed times become one run, not many.
                    db.run(where.format("next_at"), _next(t), row["id"], t.id)
                    started += _fire(
                        row, f"{trigger_words(t)}{' (late: Lumi was closed)' if late else ''}", {}, []
                    )
                continue
            seen = json.loads(state["seen"])
            now, news = _news(t, seen)
            if now != seen:
                db.run(where.format("seen"), json.dumps(now), row["id"], t.id)
            for why, values in news[:10]:
                started += _fire(row, why, values, GIVES["inbox"] if t.kind == "inbox" else [])
    return started


def _fire(row: db.Row, why: str, values: dict[str, str], outside: list[str], chain: int = 0) -> int:
    hour = clock.iso(clock.now() - timedelta(hours=1))
    if (
        db.scalar(
            "SELECT COUNT(*) FROM runs WHERE kind='workflow' AND started_at>=? AND json_extract(input,'$.workflow')=?",
            hour,
            row["id"],
        )
        >= MOST_PER_HOUR
    ):
        db.update("workflows", row["id"], enabled=0)
        db.run("DELETE FROM workflow_triggers WHERE workflow_id=?", row["id"])
        db.bump("workflows")
        alerts.raise_alert(
            "workflow",
            f"“{row['name']}” was switched off",
            f"It started {MOST_PER_HOUR} times within an hour. Maybe it starts itself by what it changes.",
            f"/workflows/{row['id']}",
            row["id"],
        )
        return 0
    start(
        row["id"],
        row["name"],
        graph_of(row),
        why,
        values=values,
        outside=outside,
        version=row["version"],
        chain=chain,
    )
    return 1


def start(
    workflow_id: str,
    name: str,
    g: Graph,
    why: str,
    *,
    values: dict[str, str] | None = None,
    outside: list[str] | None = None,
    version: int = 0,
    simulate: bool = False,
    chain: int = 0,
) -> int:
    values = {"started_by": why, **{v: "" for t in _triggers(g) for v in GIVES[t.kind]}, **(values or {})}
    with db.tx():
        run_id = db.insert(
            "runs", kind="workflow", title=name, assistant="Workflow", status="waiting", link=f"/workflows/{workflow_id}/history" if workflow_id else "", started_at=clock.iso(),
            input={"workflow": workflow_id, "version": version, "trigger": why, "graph": g.model_dump(mode="json"), "values": values, "outside": outside or [], "chain": chain},
            options={"simulate": simulate},
        )  # fmt: skip
        db.run("UPDATE runs SET root=id WHERE id=?", run_id)
        jobs.add(
            "workflow",
            f"{'Simulate ' if simulate else ''}{name}",
            why,
            link=f"/runs/{run_id}",
            tries=1,
            priority=2 if simulate else 1,
            run=run_id,
        )
        db.bump("runs")
    return run_id


def ended(run_id: int, status: str) -> None:
    """Starts the workflows that wait for this one."""
    r = runs.load(run_id)
    data = r["input"]
    if r["options"].get("simulate"):
        if status == "done" and data["version"]:
            db.run(
                "UPDATE workflow_versions SET simulated=1 WHERE workflow_id=? AND n=?",
                data["workflow"],
                data["version"],
            )
            db.bump("workflows")
        return
    if status != "done" or not data["workflow"]:
        return
    for row in db.rows("SELECT * FROM workflows WHERE enabled=1"):
        for t in _triggers(graph_of(row)):
            if t.on and t.kind == "workflow" and t.workflow == data["workflow"]:
                if data.get("chain", 0) >= LONGEST_CHAIN:
                    jobs.notify(
                        f"“{row['name']}” was not started",
                        f"{LONGEST_CHAIN} workflows started each other in a row. Lumi stopped there.",
                        f"/workflows/{row['id']}",
                        "warn",
                    )
                else:
                    _fire(
                        row,
                        f"“{r['title']}” ended",
                        {"result": r["options"].get("result", "")},
                        [],
                        data.get("chain", 0) + 1,
                    )


async def background() -> None:
    while True:
        try:
            await asyncio.to_thread(tick)
        except Exception:
            log.exception("The workflow triggers had a problem")
        await asyncio.sleep(3)


# ---- routes ----
class NewWorkflow(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    graph: Graph | None = None


class Edit(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    graph: Graph
    version: int
    note: str = Field("", max_length=120)


class Draft(BaseModel):
    graph: Graph
    workflow_id: str = ""
    name: str = Field("Workflow", max_length=80)
    version: int = 0  # set when the draft is a saved version without changes


class On(BaseModel):
    on: bool


class Start(BaseModel):
    anyway: bool = False


def _named(name: str, own: str = "") -> str:
    name = " ".join(name.split())
    if not name:
        raise invalid("name", "Give it a name")
    if db.one("SELECT 1 FROM workflows WHERE name=? AND id<>?", name, own):
        raise invalid("name", "Another workflow has this name")
    return name


@router.get("/workflows")
def list_workflows() -> dict[str, Any]:
    return {
        "items": [public(r) for r in db.rows("SELECT * FROM workflows ORDER BY updated_at DESC")],
        "revision": db.revision("workflows"),
    }


@router.post("/workflows", status_code=201)
def create_workflow(data: NewWorkflow) -> dict[str, Any]:
    name, workflow_id, now = _named(data.name), db.new_id("w"), clock.iso()
    g = data.graph or Graph(steps=[Step(id="s1", type="trigger", x=40, y=120)], links=[])
    with db.tx():
        db.insert("workflows", id=workflow_id, name=name, version=1, created_at=now, updated_at=now)
        _save(workflow_id, g, 1, "First version")
        audit.write("You", f"Create workflow {name}", "Allowed", link=f"/workflows/{workflow_id}")
    return detail(workflow_id)


@router.post("/workflows/check")
def check_draft(data: Draft) -> dict[str, Any]:
    return {"issues": check(data.graph, data.workflow_id)}


@router.post("/workflows/simulate", status_code=201)
async def simulate(data: Draft) -> dict[str, Any]:
    """A dry run: assistants think for real, but nothing is changed, sent or asked."""
    if issues := check(data.graph, data.workflow_id):
        raise ApiError(409, "problems", "Fix the problems first.", f"{len(issues)} found.", issues=issues)
    same = data.workflow_id and data.version and graph_of(_load(data.workflow_id), data.version) == data.graph
    run_id = start(
        data.workflow_id,
        data.name,
        data.graph,
        "Simulated by you",
        version=data.version if same else 0,
        simulate=True,
    )
    return {"run": run_id}


@router.get("/workflows/{workflow_id}")
def read_workflow(workflow_id: str) -> dict[str, Any]:
    return detail(workflow_id)


@router.put("/workflows/{workflow_id}")
def save_version(workflow_id: str, data: Edit) -> dict[str, Any]:
    with db.tx():
        row = _load(workflow_id)
        if row["version"] != data.version:
            raise conflict("workflow", detail(workflow_id))
        name = _named(data.name, workflow_id)
        n = db.scalar("SELECT MAX(n) FROM workflow_versions WHERE workflow_id=?", workflow_id) + 1
        db.update("workflows", workflow_id, name=name)
        _save(workflow_id, data.graph, n, data.note.strip() or "Changed")
        if name != row["name"]:
            db.run("UPDATE rules SET who=? WHERE who=?", name, row["name"])
        audit.write(
            "You",
            f"Save workflow {name}, version {n}",
            "Allowed",
            detail=data.note.strip(),
            link=f"/workflows/{workflow_id}/history",
        )
    return detail(workflow_id)


@router.delete("/workflows/{workflow_id}")
def delete_workflow(workflow_id: str) -> dict[str, bool]:
    row = _load(workflow_id)
    users = [
        r["name"]
        for r in db.rows("SELECT * FROM workflows WHERE id<>?", workflow_id)
        if any(s.type == "subflow" and s.workflow == workflow_id for s in graph_of(r).steps)
    ]
    if users:
        raise ApiError(409, "in_use", f"“{users[0]}” uses this workflow.", "Remove it there first.")
    with db.tx():
        for table in ("workflow_versions", "workflow_triggers"):
            db.run(f"DELETE FROM {table} WHERE workflow_id=?", workflow_id)
        db.run("DELETE FROM workflows WHERE id=?", workflow_id)
        db.bump("workflows")
    audit.write("You", f"Delete workflow {row['name']}", "Allowed")
    return {"ok": True}


@router.put("/workflows/{workflow_id}/enabled")
def switch(workflow_id: str, data: On) -> dict[str, Any]:
    row = _load(workflow_id)
    if data.on and (issues := check(graph_of(row), workflow_id)):
        raise ApiError(
            409, "problems", "This workflow has problems.", "Open it and press Check.", issues=issues
        )
    db.update("workflows", workflow_id, enabled=data.on)
    arm(workflow_id)
    db.bump("workflows")
    audit.write(
        "You",
        f"Switch {'on' if data.on else 'off'} workflow {row['name']}",
        "Allowed",
        link=f"/workflows/{workflow_id}/history",
    )
    return detail(workflow_id)


@router.put("/workflows/{workflow_id}/triggers/{trigger_id}")
def switch_trigger(workflow_id: str, trigger_id: str, data: On) -> dict[str, Any]:
    """Switching a start on or off is a change like any other, so it makes a new version."""
    row = _load(workflow_id)
    g = graph_of(row)
    t = next((t for t in _triggers(g) if t.id == trigger_id), None)
    if not t:
        raise not_found("trigger")
    if t.on != data.on:
        t.on = data.on
        with db.tx():
            _save(
                workflow_id,
                g,
                db.scalar("SELECT MAX(n) FROM workflow_versions WHERE workflow_id=?", workflow_id) + 1,
                f"Switched {'on' if data.on else 'off'}: {trigger_words(t)}"[:120],
            )
    return detail(workflow_id)


@router.get("/workflows/{workflow_id}/versions")
def versions(workflow_id: str) -> dict[str, Any]:
    row = _load(workflow_id)
    items = db.rows(
        "SELECT n, note, at, graph FROM workflow_versions WHERE workflow_id=? ORDER BY n DESC", workflow_id
    )
    return {
        "items": [
            {
                "n": v["n"],
                "note": v["note"],
                "at": v["at"],
                "text": as_text(Graph.model_validate_json(v["graph"])),
                "current": v["n"] == row["version"],
            }
            for v in items
        ]
    }


@router.post("/workflows/{workflow_id}/restore/{n}")
def restore(workflow_id: str, n: int) -> dict[str, Any]:
    """The old version comes back as a new one, so nothing is lost."""
    row = _load(workflow_id)
    g = graph_of(row, n)
    with db.tx():
        new = db.scalar("SELECT MAX(n) FROM workflow_versions WHERE workflow_id=?", workflow_id) + 1
        _save(workflow_id, g, new, f"Restored v{n}")
        audit.write(
            "You",
            f"Restore workflow {row['name']}, version {n}",
            "Allowed",
            link=f"/workflows/{workflow_id}/history",
        )
    return detail(workflow_id)


@router.get("/workflows/{workflow_id}/runs")
def workflow_runs(workflow_id: str) -> dict[str, Any]:
    _load(workflow_id)
    found = db.rows(
        "SELECT * FROM runs WHERE kind='workflow' AND json_extract(input,'$.workflow')=? ORDER BY id DESC LIMIT 50",
        workflow_id,
    )
    items = []
    for r in found:
        data, options = json.loads(r["input"]), json.loads(r["options"])
        items.append(
            {
                **runs.public(r, runs.steps_of(r["id"])),
                "version": data["version"],
                "trigger": data["trigger"],
                "simulated": bool(options.get("simulate")),
                "note": options.get("note", ""),
            }
        )
    return {"items": items}


@router.post("/workflows/{workflow_id}/run", status_code=201)
async def run_now(workflow_id: str, data: Start) -> dict[str, Any]:
    row = _load(workflow_id)
    if issues := check(graph_of(row), workflow_id):
        raise ApiError(
            409, "problems", "This workflow has problems.", "Open it and press Check.", issues=issues
        )
    if not data.anyway and not _version(workflow_id, row["version"])["simulated"]:
        raise ApiError(
            409,
            "not_simulated",
            "This version was never simulated.",
            "Simulate it first to see what it would do, or run it anyway.",
        )
    return {"run": start(workflow_id, row["name"], graph_of(row), "Started by you", version=row["version"])}
