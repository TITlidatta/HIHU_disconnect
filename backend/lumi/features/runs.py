"""Runs: what happened step by step. Every finished step is saved, so a run can go on, be repeated or branch off."""

from __future__ import annotations

import asyncio
import json
import logging
import operator
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Annotated, Any, TypedDict

from fastapi import APIRouter, Query
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, Field

from .. import clock, db
from ..ai import gateway, models
from ..errors import ApiError, invalid, not_found
from . import chat, jobs

log = logging.getLogger("lumi")
router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS runs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, assistant TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
  input TEXT NOT NULL DEFAULT '{}', options TEXT NOT NULL DEFAULT '{}', root INTEGER, parent INTEGER, relation TEXT NOT NULL DEFAULT '',
  main INTEGER NOT NULL DEFAULT 1, link TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL, finished_at TEXT);
CREATE TABLE IF NOT EXISTS run_steps(
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE, key TEXT NOT NULL, n INTEGER NOT NULL,
  label TEXT NOT NULL, icon TEXT NOT NULL, needs TEXT NOT NULL DEFAULT '[]', ai INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'waiting',
  input TEXT NOT NULL DEFAULT '', output TEXT, text TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', ms INTEGER NOT NULL DEFAULT 0,
  cost_nano INTEGER NOT NULL DEFAULT 0, copied INTEGER NOT NULL DEFAULT 0, started_at TEXT, UNIQUE(run_id, key));
"""


@dataclass
class Step:
    key: str
    label: str
    icon: str
    needs: tuple[str, ...]
    run: Callable[[Work], Awaitable[tuple[Any, str]]]  # returns the output and how a person reads it
    ai: bool = False


@dataclass
class Flow:
    kind: str
    assistant: str
    steps: list[Step]
    keep: Callable[[int], Awaitable[None]] | None = None  # a replay became the main result


FLOWS: dict[str, Flow] = {}


@dataclass
class Work:
    """What one step sees."""

    run_id: int
    step: str
    main: bool
    input: dict[str, Any]
    options: dict[str, Any]
    ctx: gateway.Ctx
    out: dict[str, Any] = field(default_factory=dict)

    @property
    def wish(self) -> str:
        """Extra instructions from "Branch with changes"."""
        text = self.options.get("instructions", {}).get(self.step, "")
        return f"\n\nThe user asked for this change:\n{text}" if text else ""

    def show_input(self, text: str) -> None:
        db.run("UPDATE run_steps SET input=? WHERE run_id=? AND key=?", text[:2000], self.run_id, self.step)


class Board(TypedDict):
    out: Annotated[dict[str, Any], operator.or_]


def _set(run_id: int, key: str, **values: Any) -> None:
    sets = ",".join(f"{k}=?" for k in values)
    db.run(f"UPDATE run_steps SET {sets} WHERE run_id=? AND key=?", *values.values(), run_id, key)
    db.bump("runs")


def steps_of(run_id: int) -> list[db.Row]:
    return db.rows("SELECT * FROM run_steps WHERE run_id=? ORDER BY n", run_id)


def load(run_id: int) -> db.Row:
    row = db.one("SELECT * FROM runs WHERE id=?", run_id)
    if not row:
        raise not_found("run")
    return {
        **row,
        "input": json.loads(row["input"]),
        "options": json.loads(row["options"]),
        "main": bool(row["main"]),
    }


def create(kind: str, title: str, data: dict[str, Any], link: str = "", **more: Any) -> int:
    flow = FLOWS[kind]
    with db.tx():
        run_id = db.insert(
            "runs",
            kind=kind,
            title=title,
            assistant=flow.assistant,
            status="waiting",
            input=data,
            link=link,
            started_at=clock.iso(),
            **more,
        )
        if not more.get("root"):
            db.run("UPDATE runs SET root=id WHERE id=?", run_id)
        for n, s in enumerate(flow.steps):
            db.insert(
                "run_steps",
                run_id=run_id,
                key=s.key,
                n=n,
                label=s.label,
                icon=s.icon,
                needs=list(s.needs),
                ai=s.ai,
            )
        db.bump("runs")
    return run_id


def start(run_id: int) -> None:
    r = load(run_id)
    db.update("runs", run_id, status="waiting", finished_at=None)
    jobs.add("run", r["title"], f"Run #{run_id}", link=f"/runs/{run_id}", tries=1, run=run_id)
    db.bump("runs")


def _graph(flow: Flow, node: Callable[[Step], Any]) -> Any:
    g = StateGraph(Board)
    needed = {n for s in flow.steps for n in s.needs}
    for s in flow.steps:
        g.add_node(s.key, node(s))
        g.add_edge(list(s.needs) if len(s.needs) > 1 else s.needs[0], s.key) if s.needs else g.add_edge(
            START, s.key
        )
        if s.key not in needed:
            g.add_edge(s.key, END)
    return g.compile()


async def execute(run_id: int, progress: Callable[[float, str], None] = lambda *_: None) -> str:
    """Runs what is not done yet. A step that fails does not stop the steps beside it."""
    r = load(run_id)
    flow = FLOWS[r["kind"]]
    done = {s["key"]: json.loads(s["output"]) for s in steps_of(run_id) if s["status"] == "done"}
    db.update("runs", run_id, status="running")

    def node(step: Step) -> Any:
        async def work(board: Board) -> Board:
            if step.key in done:
                return {"out": {}}
            if any(n not in board["out"] for n in step.needs):
                _set(run_id, step.key, status="paused", error="")
                return {"out": {}}
            began = time.monotonic()
            _set(run_id, step.key, status="running", error="", started_at=clock.iso())
            purpose = f"{flow.kind}.{step.key}"
            ctx = gateway.Ctx(
                purpose,
                flow.assistant,
                f"run{r['root']}",
                run_id=str(run_id),
                model=r["options"].get("model", ""),
            )
            w = Work(run_id, step.key, r["main"], r["input"], r["options"], ctx, dict(board["out"]))
            try:
                output, text = await step.run(w)
                result: dict[str, Any] = {
                    "status": "done",
                    "output": json.dumps(output, ensure_ascii=False),
                    "text": text,
                }
            except asyncio.CancelledError:
                _set(run_id, step.key, status="waiting")
                raise
            except Exception as e:
                if not isinstance(e, (ApiError, OSError, ValueError)):
                    log.exception("Step %s of run %s failed", step.key, run_id)
                output, result = None, {"status": "failed", "error": _why(e)}
            cost = db.scalar(
                "SELECT COALESCE(SUM(cost_nano),0) FROM calls WHERE run_id=? AND purpose=?",
                str(run_id),
                purpose,
            )
            _set(run_id, step.key, ms=int((time.monotonic() - began) * 1000), cost_nano=cost, **result)
            ready = sum(s["status"] == "done" for s in steps_of(run_id))
            progress(ready / len(flow.steps), step.label)
            return {"out": {step.key: output} if result["status"] == "done" else {}}

        return work

    await _graph(flow, node).ainvoke({"out": done})
    states = [s["status"] for s in steps_of(run_id)]
    status = "done" if all(s == "done" for s in states) else "partly" if "done" in states else "failed"
    db.update("runs", run_id, status=status, finished_at=clock.iso())
    db.bump("runs")
    return status


def _why(e: Exception) -> str:
    if isinstance(e, gateway.NoModel):
        return (
            "None of the models answered. "
            + "; ".join(f"{t['model']}: {t['reason']}" for t in e.extra["tries"])
            + "."
        )
    if isinstance(e, ApiError):
        return f"{e.message} {e.hint}".strip()
    return str(e) or type(e).__name__


@jobs.handler("run")
async def _job(job: jobs.Job) -> str:
    run_id = job.payload["run"]
    try:
        status = await execute(run_id, job.step)
    except asyncio.CancelledError:
        if db.scalar("SELECT status FROM jobs WHERE id=?", job.id) == "cancelled":
            db.update("runs", run_id, status="cancelled", finished_at=clock.iso())
            db.bump("runs")
        raise
    if status != "done":
        broken = db.one(
            "SELECT label, error FROM run_steps WHERE run_id=? AND status='failed' ORDER BY n", run_id
        )
        jobs.notify(
            f"{job.title}: a step failed",
            f"{broken['label']}: {broken['error']}" if broken else "",
            f"/runs/{run_id}",
            "bad",
        )
        raise jobs.GiveUp(f"{broken['label']}: {broken['error']}" if broken else "A step failed")
    return "All steps done"


def recover() -> None:
    db.run("UPDATE run_steps SET status='waiting' WHERE status='running'")
    db.run("UPDATE runs SET status='waiting' WHERE status='running'")


# ---- replies in Chat are runs too ----
@chat.finished.append
def _reply(m: db.Row) -> None:
    states = {"finished": "done", "stopped": "cancelled", "dropped": "partly"}
    old = db.one("SELECT id FROM runs WHERE kind='chat' AND link=?", f"/chat/{m['chat_id']}?m={m['id']}")
    title = db.scalar("SELECT title FROM chats WHERE id=?", m["chat_id"]) or "Chat"
    from . import assistants

    with db.tx():
        if old:
            db.run("DELETE FROM runs WHERE id=?", old["id"])
        run_id = db.insert(
            "runs", **({"id": old["id"]} if old else {}), kind="chat", title=title, assistant=assistants.load(m["assistant"])["name"],
            status=states.get(m["status"], "failed"), link=f"/chat/{m['chat_id']}?m={m['id']}", started_at=m["at"], finished_at=m["finished_at"],
        )  # fmt: skip
        db.run("UPDATE runs SET root=id WHERE id=?", run_id)
        before = ""
        for n, c in enumerate(m["cards"]):
            state = {"done": "done", "would": "done", "running": "paused", "waiting": "paused"}.get(
                c["status"], "failed"
            )
            error = c["text"] if state == "failed" else ""
            db.insert(
                "run_steps",
                run_id=run_id,
                key=f"tool{n}",
                n=n,
                label=c["title"],
                icon=c["icon"],
                needs=[before] if before else [],
                status=state,
                text=c["text"],
                error=error,
            )
            before = f"tool{n}"
        tries = db.rows("SELECT ms FROM calls WHERE message_id=?", m["id"])
        db.insert(
            "run_steps", run_id=run_id, key="answer", n=len(m["cards"]), label="Write the answer", icon="message-square", needs=[before] if before else [], ai=True,
            status="done" if m["status"] == "finished" else "failed", text=m["text"], error=(m["error"] or {}).get("message", "" if m["status"] == "finished" else "Stopped by you"),
            ms=sum(t["ms"] for t in tries), cost_nano=m["cost_nano"],
        )  # fmt: skip
        db.bump("runs")


# ---- routes ----
def public(r: db.Row, steps: list[db.Row]) -> dict[str, Any]:
    spent = [s for s in steps if not s["copied"]]
    return {
        **{k: r[k] for k in ("id", "kind", "title", "assistant", "status", "root", "parent", "relation", "link", "started_at", "finished_at")},
        "main": bool(r["main"]), "ms": sum(s["ms"] for s in spent), "cost_nano": sum(s["cost_nano"] for s in spent),
        "steps_done": sum(s["status"] == "done" for s in steps), "steps_total": len(steps), "can_replay": r["kind"] in FLOWS,
    }  # fmt: skip


def detail(run_id: int) -> dict[str, Any]:
    r, steps = load(run_id), steps_of(run_id)
    layer: dict[str, int] = {}
    for s in steps:
        s["needs"], s["ai"], s["copied"] = json.loads(s["needs"]), bool(s["ai"]), bool(s["copied"])
        layer[s["key"]] = s["layer"] = max((layer.get(n, 0) + 1 for n in s["needs"]), default=0)
        s.pop("output")
    models_ = [
        x["model"]
        for x in db.rows("SELECT DISTINCT model FROM calls WHERE run_id=? AND status='ok'", str(run_id))
    ]
    family = (
        db.rows("SELECT id, relation, status, main, started_at FROM runs WHERE root=? ORDER BY id", r["root"])
        if r["root"]
        else []
    )
    return {**public(r, steps), "steps": steps, "models": models_, "options": r["options"], "family": family}


@router.get("/runs")
def list_runs(
    kind: str = "", status: str = "", page: int = Query(1, ge=1), size: int = Query(30, ge=1, le=200)
) -> dict[str, Any]:
    where, args = ["1=1"], []
    for column, value in (("kind", kind), ("status", status)):
        if value:
            where.append(f"{column}=?")
            args.append(value)
    sql = " AND ".join(where)
    found = db.rows(
        f"SELECT * FROM runs WHERE {sql} ORDER BY id DESC LIMIT ? OFFSET ?", *args, size, (page - 1) * size
    )
    return {
        "items": [public(r, steps_of(r["id"])) for r in found], "total": db.scalar(f"SELECT COUNT(*) FROM runs WHERE {sql}", *args),
        "page": page, "size": size, "kinds": [r["kind"] for r in db.rows("SELECT DISTINCT kind FROM runs ORDER BY 1")],
    }  # fmt: skip


@router.get("/runs/{run_id}")
def read_run(run_id: int) -> dict[str, Any]:
    return detail(run_id)


def _repeatable(run_id: int) -> db.Row:
    r = load(run_id)
    if r["kind"] not in FLOWS:
        raise ApiError(
            409, "not_repeatable", "This kind of run cannot be repeated here.", "Open it where it started."
        )
    return r


@router.post("/runs/{run_id}/resume")
def resume(run_id: int) -> dict[str, Any]:
    r = _repeatable(run_id)
    if r["status"] in ("running", "waiting"):
        raise ApiError(409, "busy", "This run is still working.", "Wait until it ends.")
    db.run("UPDATE run_steps SET status='waiting', error='' WHERE run_id=? AND status<>'done'", run_id)
    start(run_id)
    return detail(run_id)


class Change(BaseModel):
    step: str
    instructions: str = Field("", max_length=4000)
    model: str = ""


def _copy(r: db.Row, relation: str, options: dict[str, Any], again: set[str]) -> dict[str, Any]:
    with db.tx():
        new = create(
            r["kind"],
            r["title"],
            r["input"],
            r["link"],
            options=options,
            root=r["root"],
            parent=r["id"],
            relation=relation,
            main=False,
        )
        for s in steps_of(r["id"]):
            if s["status"] == "done" and s["key"] not in again:
                _set(
                    new,
                    s["key"],
                    status="done",
                    output=s["output"],
                    text=s["text"],
                    input=s["input"],
                    ms=s["ms"],
                    cost_nano=s["cost_nano"],
                    copied=1,
                )
        start(new)
    return detail(new)


@router.post("/runs/{run_id}/replay")
def replay(run_id: int) -> dict[str, Any]:
    """The same run again from the start, next to the old one."""
    r = _repeatable(run_id)
    return _copy(r, "replay", r["options"], {s["key"] for s in steps_of(run_id)})


@router.post("/runs/{run_id}/branch")
def branch(run_id: int, data: Change) -> dict[str, Any]:
    """A copy that takes over everything before one step and changes that step."""
    r = _repeatable(run_id)
    steps = {s.key: s for s in FLOWS[r["kind"]].steps}
    if data.step not in steps:
        raise invalid("step", "Unknown step")
    if data.model and data.model not in models.BY_ID:
        raise invalid("model", "Unknown model")
    again = {data.step}
    for s in FLOWS[r["kind"]].steps:
        if again & set(s.needs):
            again.add(s.key)
    options = {
        **r["options"],
        "instructions": {**r["options"].get("instructions", {}), data.step: data.instructions.strip()},
    }
    if data.model:
        options["model"] = data.model
    return _copy(r, "branch", options, again)


@router.get("/runs/{run_id}/compare/{other_id}")
def compare(run_id: int, other_id: int) -> dict[str, Any]:
    a, b = detail(run_id), detail(other_id)
    if a["root"] != b["root"]:
        raise ApiError(
            409,
            "not_related",
            "These two runs do not belong together.",
            "Choose a replay or a branch of the same run.",
        )
    after = {s["key"]: s for s in b["steps"]}
    rows, words = (
        [],
        {(True, True): "same", (False, True): "new", (True, False): "missing", (False, False): "missing"},
    )
    for s in a["steps"]:
        t = after[s["key"]]
        both = (s["status"] == "done", t["status"] == "done")
        result = "changed" if both == (True, True) and s["text"] != t["text"] else words[both]
        short = [{k: x[k] for k in ("status", "ms", "cost_nano", "copied")} for x in (s, t)]
        rows.append({"key": s["key"], "label": s["label"], "a": short[0], "b": short[1], "result": result})

    def text(r: dict[str, Any]) -> str:
        return "\n".join(
            f"{s['label']}\n{s['text']}\n"
            for s in r["steps"]
            if s["text"] and (s["ai"] or s["status"] != "done")
        )

    return {"a": {**a, "text": text(a)}, "b": {**b, "text": text(b)}, "steps": rows}


@router.post("/runs/{run_id}/keep")
async def keep(run_id: int) -> dict[str, Any]:
    r = _repeatable(run_id)
    if r["status"] != "done":
        raise ApiError(
            409, "not_done", "Only a run that finished can be the main result.", "Resume it first."
        )
    with db.tx():
        db.run("UPDATE runs SET main=(id=?) WHERE root=?", run_id, r["root"])
        db.bump("runs")
    if action := FLOWS[r["kind"]].keep:
        await action(run_id)
    return detail(run_id)
