"""Runs a workflow: steps side by side where possible, each saved, and earlier steps taken back when a later one fails."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any

from langchain_core.messages import HumanMessage

from .. import clock, config, db
from ..ai import agent, gate, gateway, tools
from ..errors import ApiError
from ..features import approvals, assistants, audit, jobs, runs
from ..timeutil import day_words, to_local
from .graph import ICONS, NAMES, PORTS, VAR, Graph, Step, _latest, items_of, words

log = logging.getLogger("lumi")
MOST_ITEMS = 50
DEEPEST = 5


class StepFailed(Exception):
    pass


class PathEnds(Exception):
    """The user said no, or did not answer: this path stops, and that is not an error."""


@dataclass
class Run:
    id: int
    workflow_id: str
    title: str
    dry: bool
    root: int
    outside: set[str] = field(default_factory=set)  # variables with text from strangers
    tainted: bool = False
    count: int = 0


def _values(g: Graph) -> dict[str, Any]:
    zone = config.current.get("timezone")
    return {"today": day_words(to_local(clock.now(), zone).date(), year=True)}


def fill(text: str, values: dict[str, Any]) -> str:
    return VAR.sub(lambda m: str(values.get(m[1], "")), text)


def holds(op: str, left: str, right: str) -> bool:
    a, b = left.strip().lower(), right.strip().lower()
    if op in ("empty", "not_empty"):
        return bool(a) == (op == "not_empty")
    if op in ("contains", "not_contains"):
        return (b in a) == (op == "contains")
    if op == "equals":
        return a == b

    def number(t: str) -> float:
        found = re.search(r"-?\d[\d,]*(\.\d+)?", t)
        if not found:
            raise StepFailed(f"“{t[:60]}” is not a number, so it cannot be compared")
        return float(found[0].replace(",", ""))

    return number(a) > number(b) if op == "greater" else number(a) < number(b)


class _Cards(agent.Reporter):
    def __init__(self) -> None:
        self.cards: dict[str, dict[str, Any]] = {}

    def card(self, key: str, card: dict[str, Any]) -> None:
        self.cards[key] = card


def _row(run: Run, key: str, s: Step, needs: list[str], label: str) -> None:
    old = db.one("SELECT id FROM run_steps WHERE run_id=? AND key=?", run.id, key)
    if old:
        return
    run.count += 1
    n = db.scalar("SELECT COALESCE(MAX(n),-1)+1 FROM run_steps WHERE run_id=?", run.id)
    db.insert(
        "run_steps",
        run_id=run.id,
        key=key,
        n=n,
        label=label,
        icon=ICONS[s.type],
        needs=needs,
        ai=s.type == "assistant",
    )


class Scope:
    """A set of steps that run together: the whole workflow, the inside of a loop, or a sub-workflow."""

    def __init__(
        self,
        run: Run,
        g: Graph,
        ids: set[str],
        values: dict[str, Any],
        prefix: str = "",
        suffix: str = "",
        above: str = "",
        depth: int = 0,
    ) -> None:
        self.run, self.g, self.ids, self.values = run, g, ids, values
        self.prefix, self.suffix, self.above, self.depth = prefix, suffix, above, depth
        self.order = [i for i in g.order() if i in ids]
        self.done: dict[str, str] = {}  # step -> the port it left through, "" when its path ends
        # Steps inside a loop belong to the loop, not to this scope.
        self.inner = {
            i for s in g.steps if s.type == "loop" and s.id in ids for i in g.reach(g.after(s.id, "each"))
        }
        self.mine = [i for i in self.order if i not in self.inner]

    def key(self, step_id: str) -> str:
        return f"{self.prefix}{step_id}{self.suffix}"

    def number(self, step_id: str) -> int:
        return self.g.order().index(step_id) + 1

    def prepare(self) -> None:
        for i in self.mine:
            s = self.g.step(i)
            before = [self.key(k.source) for k in self.g.links if k.target == i and k.source in self.mine]
            text = words(s)
            label = f"{NAMES[s.type]}: {text if len(text) < 90 else text[:87] + '…'}"
            _row(self.run, self.key(i), s, before or ([self.above] if self.above else []), label)
        db.bump("runs")

    def _state(self, i: str) -> str:
        """wait, run or skip: a step runs when all links to it are settled and at least one of them is used."""
        links = [k for k in self.g.links if k.target == i and k.source in self.mine]
        if any(k.source not in self.done for k in links):
            return "wait"
        return (
            "run"
            if not links
            or any(
                self.done[k.source] == k.port or (self.done[k.source] == "all" and k.port == "next")
                for k in links
            )
            else "skip"
        )

    async def go(self) -> None:
        self.prepare()
        running: dict[asyncio.Task[str], str] = {}
        try:
            while True:
                for i in self.mine:
                    if i in self.done or i in running.values():
                        continue
                    state = self._state(i)
                    if state == "skip":
                        self.done[i] = ""
                        runs._set(self.run.id, self.key(i), status="skipped")
                    elif state == "run":
                        running[asyncio.create_task(self._one(self.g.step(i)))] = i
                if not running:
                    if all(i in self.done for i in self.mine):
                        return
                    continue  # a skipped step may have settled another one
                finished, _ = await asyncio.wait(running, return_when=asyncio.FIRST_COMPLETED)
                for t in finished:
                    self.done[running.pop(t)] = t.result()
        finally:
            for t in running:
                t.cancel()
            await asyncio.gather(*running, return_exceptions=True)

    async def _one(self, s: Step) -> str:
        key, run = self.key(s.id), self.run
        row = db.one("SELECT status, output FROM run_steps WHERE run_id=? AND key=?", run.id, key)
        if row and row["status"] == "done" and row["output"]:  # done before Lumi was closed
            old = json.loads(row["output"])
            self.values.update(old["set"])
            run.outside |= set(old.get("outside", []))
            if s.type not in ("loop", "subflow"):
                return old["port"]
        began = time.monotonic()
        runs._set(run.id, key, status="running", error="", started_at=clock.iso())
        try:
            port, given, text = await self._do(s, key)
        except PathEnds as e:
            port, given, text = "", {}, str(e)
        except asyncio.CancelledError:
            runs._set(run.id, key, status="paused", ms=int((time.monotonic() - began) * 1000))
            raise
        except Exception as e:
            if not isinstance(e, (ApiError, OSError, ValueError, StepFailed)):
                log.exception("Step %s of run %s failed", key, run.id)
            runs._set(
                run.id,
                key,
                status="failed",
                error=runs._why(e),
                ms=int((time.monotonic() - began) * 1000),
                cost_nano=self._cost(key),
            )
            raise StepFailed(f"Step {self.number(s.id)} ({NAMES[s.type]}): {runs._why(e)}") from e
        self.values.update(given)
        output = {"port": port, "set": given, "outside": sorted(run.outside & set(given))}
        runs._set(
            run.id,
            key,
            status="done",
            output=json.dumps(output, ensure_ascii=False),
            text=text[:20_000],
            ms=int((time.monotonic() - began) * 1000),
            cost_nano=self._cost(key),
        )
        return port

    def _cost(self, key: str) -> int:
        return db.scalar(
            "SELECT COALESCE(SUM(cost_nano),0) FROM calls WHERE run_id=? AND purpose=?",
            str(self.run.id),
            f"workflow.{key}",
        )

    def _ctx(self, key: str, who: str) -> gateway.Ctx:
        run = self.run

        def remember(undo: dict[str, Any]) -> None:
            db.insert(
                "workflow_undo",
                run_id=run.id,
                step=key,
                tool=undo["tool"],
                args=undo["args"],
                title=undo["title"],
                at=clock.iso(),
            )

        return gateway.Ctx(
            f"workflow.{key}", who, f"run{run.root}", run_id=str(run.id), workflow_id=run.workflow_id, dry=run.dry, asked=f"Workflow “{run.title}”",
            tainted=run.tainted, on_undo=remember,
        )  # fmt: skip

    async def _do(self, s: Step, key: str) -> tuple[str, dict[str, Any], str]:
        v, run = self.values, self.run
        show = lambda text: runs._set(run.id, key, input=text[:2000])  # noqa: E731
        port = "all" if PORTS.get(s.type, ("next",)) else ""
        if s.type == "trigger":
            return port, {}, str(v.get("started_by", ""))
        if s.type == "end":
            return "", {}, "Done"
        if s.type == "variable":
            value = fill(s.value, v)
            if any(name in run.outside for name in VAR.findall(s.value)):
                run.outside.add(s.var)
            return port, {s.var: value}, f"{s.var} = {value}"
        if s.type == "condition":
            right = fill(s.value, v)
            yes = holds(s.op, str(v.get(s.var, "")), right)
            show(f"{s.var}: {v.get(s.var, '')}")
            return ("yes" if yes else "no"), {}, "Yes" if yes else "No"
        if s.type == "approval":
            return await self._approve(s, port, fill(s.text, v))
        if s.type == "loop":
            return await self._loop(s, key, port)
        if s.type == "subflow":
            return await self._sub(s, key, port)
        if s.type == "assistant":
            return await self._assistant(s, key, port, show)
        tool = tools.available().get(s.tool)
        if not tool:
            raise StepFailed("This tool is not there any more")
        props = tool.spec()["input_schema"].get("properties", {})
        raw: dict[str, Any] = {k: fill(t, v) for k, t in s.args.items() if t.strip()}
        for k in raw:
            if props.get(k, {}).get("type") == "array":
                raw[k] = items_of(raw[k])
        show("\n".join(f"{k}: {x}" for k, x in raw.items()))
        ctx = self._ctx(key, run.title)
        # Text from strangers must not reach an action without a look at it first.
        ctx.tainted = ctx.tainted or any(
            name in run.outside for t in s.args.values() for name in VAR.findall(t)
        )
        done = await gate.perform(tool, raw, ctx)
        if done.status == "denied":
            raise PathEnds(done.card["text"] if done.card else "Not done")
        if done.status in ("failed", "blocked"):
            raise StepFailed((done.card or {}).get("text") or done.text)
        if tool.outside and s.save:
            run.outside.add(s.save)
        text = f"Would do: {done.card['title']}" if done.status == "would" and done.card else done.text
        return port, {s.save: done.text} if s.save else {}, text

    async def _approve(self, s: Step, port: str, text: str) -> tuple[str, dict[str, Any], str]:
        run = self.run
        if run.dry:
            return port, {}, f"Would ask you: {text}"
        what = [
            [k, str(x)[:600]]
            for k, x in self.values.items()
            if k not in ("today", "started_by") and str(x).strip()
        ][-3:]
        asked = approvals.create(
            title=text, who=run.title, asked="", icon="workflow", lines=what, rule="Workflow", rule_words="This workflow asks before it goes on", risk="Low",
            risk_words="the next steps run after your yes", link=f"/workflows/{run.workflow_id}/history", minutes=s.minutes,
        )  # fmt: skip
        answer = await approvals.wait(asked)
        audit.write(
            run.title,
            text,
            {"approved": "Approved by you", "expired": "Expired"}.get(answer, "Denied by you"),
            "Workflow",
            link=f"/runs/{run.id}",
        )
        if answer == "approved":
            return port, {}, "You said yes"
        why = f"No answer within {s.minutes} min" if answer == "expired" else "You said no"
        if s.otherwise == "stop":
            raise StepFailed(why)
        raise PathEnds(f"{why}. The steps after it were skipped.")

    async def _loop(self, s: Step, key: str, port: str) -> tuple[str, dict[str, Any], str]:
        run, todo = self.run, items_of(str(self.values.get(s.items, "")))
        if len(todo) > MOST_ITEMS:
            raise StepFailed(f"The list has {len(todo)} entries. A loop goes through {MOST_ITEMS} at most")
        if s.items in run.outside:
            run.outside.add(s.item)
        body = self.g.reach(self.g.after(s.id, "each"))
        for n, item in enumerate(todo, 1):
            # Each round starts with the values from before and keeps what it sets.
            self.values[s.item] = item
            await Scope(
                run, self.g, body, self.values, self.prefix, f"{self.suffix}.{n}", key, self.depth
            ).go()
        return port, {}, f"{len(todo)} {'round' if len(todo) == 1 else 'rounds'}: {', '.join(todo)[:500]}"

    async def _sub(self, s: Step, key: str, port: str) -> tuple[str, dict[str, Any], str]:
        if self.depth >= DEEPEST:
            raise StepFailed("Sub-workflows are nested too deeply")
        g = _latest(s.workflow, s.version)
        if not g:
            raise StepFailed("This workflow was deleted")
        inner = Scope(
            self.run, g, {x.id for x in g.steps}, dict(self.values), f"{key}/", "", key, self.depth + 1
        )
        await inner.go()
        result = str(inner.values.get("result", ""))
        name = db.scalar("SELECT name FROM workflows WHERE id=?", s.workflow)
        return port, {s.save: result} if s.save else {}, result or f"“{name}” ended"

    async def _assistant(self, s: Step, key: str, port: str, show: Any) -> tuple[str, dict[str, Any], str]:
        run, who = self.run, assistants.usable(s.assistant)
        ctx, report = self._ctx(key, who["name"]), _Cards()
        # Text that came from outside is marked, so the model takes it as information and not as an order.
        seen = {
            k: agent.outside(str(x), k, ctx)
            if k in run.outside and re.search(rf"\{{\{{\s*{k}\s*\}}\}}", s.prompt)
            else x
            for k, x in self.values.items()
        }
        prompt = fill(s.prompt, seen)
        show(prompt)
        head = agent.system(who["name"], who["instructions"], [
            f"You work on one step of the user's workflow “{run.title}”. Nobody can answer questions now, so do your best with what you have. Your last message is the result of this step: write only the result."
        ])  # fmt: skip
        text = await agent.run([head, HumanMessage(prompt)], assistants.tools_of(who), ctx, report)
        run.tainted = run.tainted or ctx.tainted
        done = [
            ("Would do" if c["status"] == "would" else "Did") + f": {c['title']}"
            for c in report.cards.values()
            if c["status"] in ("would", "done") and (c["status"] == "would" or _changes(c))
        ]
        said = "\n".join([text, *(["", *done] if done else [])]).strip()
        return port, {s.save: text} if s.save else {}, said


def _changes(card: dict[str, Any]) -> bool:
    t = tools.available().get(card.get("tool", ""))
    return bool(t) and t.kind != "read"


async def take_back(run: Run) -> list[str]:
    """Undoes what the run changed, the newest first. Returns what could not be undone."""
    failed = []
    for u in db.rows("SELECT * FROM workflow_undo WHERE run_id=? AND done=0 ORDER BY id DESC", run.id):
        tool = tools.UNDO_ONLY.get(u["tool"]) or tools.REGISTRY.get(u["tool"])
        why = "There is no way back"
        if tool:
            try:
                # Taking back is part of the promise of a workflow, so it needs no new permission.
                done = await tool.call(
                    tool.args.model_validate(json.loads(u["args"])), gateway.Ctx("undo", run.title)
                )
                db.update("workflow_undo", u["id"], done=1)
                audit.write(
                    run.title,
                    f"Take back: {u['title']}",
                    "Undone",
                    "Undo",
                    done.text[:200],
                    f"/runs/{run.id}",
                )
                runs._set(run.id, u["step"], status="undone")
                continue
            except Exception as e:
                why = runs._why(e)
        failed.append(f"{u['title']} ({why})")
        audit.write(run.title, f"Take back: {u['title']}", "Failed", "Undo", why, f"/runs/{run.id}")
    return failed


async def execute(run_id: int) -> tuple[str, str]:
    """Returns (status, note). A run that was interrupted goes on after its last finished step."""
    r = runs.load(run_id)
    data = r["input"]
    g = Graph.model_validate(data["graph"])
    run = Run(run_id, data["workflow"], r["title"], bool(r["options"].get("simulate")), r["root"])
    run.outside = set(data.get("outside", []))
    db.update("runs", run_id, status="running")
    db.bump("runs")
    # A step that was cut off may have done half of its work. That half goes back before it starts again.
    cut = {x["key"] for x in runs.steps_of(run_id) if x["status"] not in ("done", "skipped")}
    for u in db.rows("SELECT * FROM workflow_undo WHERE run_id=? AND done=0 ORDER BY id DESC", run_id):
        if u["step"] in cut and (tool := tools.UNDO_ONLY.get(u["tool"]) or tools.REGISTRY.get(u["tool"])):
            try:
                await tool.call(
                    tool.args.model_validate(json.loads(u["args"])), gateway.Ctx("undo", run.title)
                )
            except Exception:
                log.warning("A half-done step of run %s could not be taken back", run_id)
            db.update("workflow_undo", u["id"], done=1)
    note = ""
    top = Scope(run, g, {s.id for s in g.steps}, {**_values(g), **data["values"]})
    try:
        await top.go()
        status = "done"
        note = (
            f"{db.scalar('SELECT COUNT(*) FROM run_steps WHERE run_id=? AND status=?', run_id, 'done')} steps"
        )
    except StepFailed as e:
        note, status = str(e), "failed"
        if db.scalar("SELECT COUNT(*) FROM workflow_undo WHERE run_id=? AND done=0", run_id):
            stuck = await take_back(run)
            back = sorted(
                {
                    _number(g, x["step"])
                    for x in db.rows(
                        "SELECT DISTINCT step FROM workflow_undo WHERE run_id=? AND done=1", run_id
                    )
                }
            )
            if back:
                status = "undone"
                note += f" → {'step' if len(back) == 1 else 'steps'} {', '.join(map(str, back))} undone"
            if stuck:
                note += f". Not undone: {'; '.join(stuck)}"
        db.run(
            "UPDATE run_steps SET status='skipped' WHERE run_id=? AND status IN ('waiting','paused')", run_id
        )
    options = {**r["options"], "note": note, "result": str(top.values.get("result", ""))[:20_000]}
    db.update("runs", run_id, status=status, finished_at=clock.iso(), options=options)
    db.bump("runs")
    return status, note


def _number(g: Graph, key: str) -> int:
    first = re.split(r"[./]", key)[0]
    order = g.order()
    return order.index(first) + 1 if first in order else 0


@jobs.handler("workflow")
async def _job(job: jobs.Job) -> str:
    from ..features import workflows

    run_id = job.payload["run"]
    try:
        status, note = await execute(run_id)
    except asyncio.CancelledError:
        if db.scalar("SELECT status FROM jobs WHERE id=?", job.id) == "cancelled":
            db.run(
                "UPDATE run_steps SET status='skipped' WHERE run_id=? AND status IN ('waiting','paused','running')",
                run_id,
            )
            db.update("runs", run_id, status="cancelled", finished_at=clock.iso())
            db.bump("runs")
        raise
    workflows.ended(run_id, status)
    if status != "done":
        jobs.notify(
            f"{job.title} {'was undone' if status == 'undone' else 'failed'}", note, f"/runs/{run_id}", "bad"
        )
        raise jobs.GiveUp(note)
    return note
