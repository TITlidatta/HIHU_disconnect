"""What a workflow is: steps and links. Checking it, and describing it in words."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from .. import db
from ..ai import tools
from ..features import files
from ..features.calendar import Repeat
from ..timeutil import parse_local, repeat_words

Type = Literal[
    "trigger", "assistant", "action", "condition", "loop", "variable", "subflow", "approval", "end"
]
Port = Literal["next", "yes", "no", "each"]
PORTS: dict[str, tuple[str, ...]] = {"condition": ("yes", "no"), "loop": ("each", "next"), "end": ()}
NAMES = {
    "trigger": "Trigger", "assistant": "Assistant", "action": "Action", "condition": "Condition", "loop": "Loop", "variable": "Variable",
    "subflow": "Sub-workflow", "approval": "Approval", "end": "End",
}  # fmt: skip
ICONS = {
    "trigger": "clock", "assistant": "bot", "action": "play", "condition": "git-branch", "loop": "repeat", "variable": "tag", "subflow": "workflow",
    "approval": "shield-check", "end": "circle-check",
}  # fmt: skip
OPS = {
    "not_empty": "is not empty",
    "empty": "is empty",
    "contains": "contains",
    "not_contains": "does not contain",
    "equals": "is",
    "greater": "is more than",
    "less": "is less than",
}
VAR = re.compile(r"\{\{\s*([^{}]*?)\s*\}\}")
NAME = re.compile(r"[a-z][a-z0-9_]{0,39}")
# What each kind of start puts into variables.
GIVES = {
    "schedule": [],
    "file": ["file"],
    "inbox": ["mail_from", "mail_subject", "mail_text"],
    "event": ["event_title", "event_place", "event_people"],
    "workflow": ["result"],
}
ALWAYS = ["today", "started_by"]


class Trigger(BaseModel):
    id: str
    kind: Literal["schedule", "file", "inbox", "event", "workflow"]
    on: bool = True
    start_local: str = ""
    tz: str = ""
    repeat: Repeat | None = None
    folder: str = ""
    pattern: str = Field("*", max_length=100)
    title: str = Field("", max_length=200)
    when: Literal["starts", "ends"] = "ends"
    workflow: str = ""


class Step(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")
    type: Type
    x: float = 0
    y: float = 0
    triggers: list[Trigger] = Field(default_factory=list, max_length=10)
    assistant: str = ""
    prompt: str = Field("", max_length=20_000)
    save: str = ""  # the variable that takes the result
    tool: str = ""
    args: dict[str, str] = {}
    var: str = ""
    op: str = "not_empty"
    value: str = Field("", max_length=20_000)
    items: str = ""
    item: str = "item"
    workflow: str = ""
    version: int = 0  # 0: always the newest
    text: str = Field("", max_length=1000)
    minutes: int = 10
    otherwise: Literal["skip", "stop"] = "skip"


class Link(BaseModel):
    source: str
    target: str
    port: Port = "next"


class Graph(BaseModel):
    steps: list[Step] = Field(max_length=100)
    links: list[Link] = Field(max_length=300)

    def step(self, step_id: str) -> Step:
        return next(s for s in self.steps if s.id == step_id)

    def after(self, step_id: str, port: str | None = None) -> list[str]:
        return [k.target for k in self.links if k.source == step_id and port in (None, k.port)]

    def reach(self, starts: list[str]) -> set[str]:
        """The given steps and everything behind them."""
        seen, todo = set(), list(starts)
        while todo:
            if (s := todo.pop()) not in seen:
                seen.add(s)
                todo += self.after(s)
        return seen

    def order(self) -> list[str]:
        """Steps in the order they can run. Steps in a circle are left out."""
        left = {s.id: {k.source for k in self.links if k.target == s.id} for s in self.steps}
        out: list[str] = []
        while ready := [s for s, needs in left.items() if needs <= set(out)]:
            out += ready
            for s in ready:
                del left[s]
        return out


def items_of(text: str) -> list[str]:
    """A list from a text: one thing per line, or separated by commas when it is a single line."""
    lines = [re.sub(r"^\s*(?:[-*•]|\d+[.)])\s+", "", x).strip() for x in text.splitlines()]
    lines = [x for x in lines if x]
    return [x.strip() for x in lines[0].split(",") if x.strip()] if len(lines) == 1 else lines


def used(step: Step) -> list[tuple[str, str]]:
    """(field, variable) for each variable a step reads."""
    texts = {
        "prompt": step.prompt,
        "value": step.value,
        "text": step.text,
        **{f"args.{k}": v for k, v in step.args.items()},
    }
    active = {
        "assistant": ["prompt"],
        "action": [k for k in texts if k.startswith("args.")],
        "condition": ["value"],
        "variable": ["value"],
        "approval": ["text"],
    }
    out = [(f, v) for f in active.get(step.type, []) for v in VAR.findall(texts[f])]
    if step.type == "condition" and step.var:
        out.append(("var", step.var))
    if step.type == "loop" and step.items:
        out.append(("items", step.items))
    return out


def sets(step: Step) -> list[str]:
    if step.type == "variable":
        return [step.var]
    if step.type == "loop":
        return [step.item]
    if step.type == "trigger":
        return [*ALWAYS, *(v for t in step.triggers for v in GIVES[t.kind])]
    return [step.save] if step.type in ("assistant", "action", "subflow") and step.save else []


def _trigger_problem(t: Trigger, own: str) -> str:
    if t.kind == "schedule":
        try:
            parse_local(t.start_local)
        except ValueError:
            return "needs a date and time to start"
    if t.kind == "file":
        if not t.folder:
            return "has no folder to watch. Pick one"
        if not Path(t.folder).is_dir() or not files.folder_of(t.folder):
            return "watches a folder that is not allowed or does not exist. Pick one from Files"
    if t.kind == "event" and not t.title.strip():
        return "needs a word from the title of the event"
    if t.kind == "workflow":
        if not t.workflow:
            return "has no workflow to wait for. Pick one"
        if t.workflow == own:
            return "waits for itself. Pick another workflow"
        if not db.one("SELECT 1 FROM workflows WHERE id=?", t.workflow):
            return "waits for a workflow that was deleted"
    return ""


def _latest(workflow_id: str, version: int = 0) -> Graph | None:
    row = db.one(
        "SELECT graph FROM workflow_versions WHERE workflow_id=? AND (n=? OR ?=0) ORDER BY n DESC LIMIT 1",
        workflow_id,
        version,
        version,
    )
    return Graph.model_validate_json(row["graph"]) if row else None


def _calls(workflow_id: str, version: int, target: str, depth: int = 0) -> bool:
    """Does this workflow lead back to the target?"""
    if workflow_id == target:
        return True
    g = _latest(workflow_id, version) if depth < 10 else None
    return bool(g) and any(
        _calls(s.workflow, s.version, target, depth + 1)
        for s in g.steps
        if s.type == "subflow" and s.workflow
    )


def _step_problems(g: Graph, s: Step, own: str) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    add = lambda field, text: out.append((field, text))  # noqa: E731
    if s.type == "trigger":
        for i, t in enumerate(s.triggers):
            if t.on and (why := _trigger_problem(t, own)):
                add(f"triggers.{i}", why)
    if s.type == "assistant":
        a = db.one("SELECT name, enabled FROM assistants WHERE id=?", s.assistant)
        if not s.assistant:
            add("assistant", "has no assistant. Pick one")
        elif not a:
            add("assistant", "uses an assistant that was deleted")
        elif not a["enabled"]:
            add("assistant", f"uses {a['name']}, which is switched off")
        if not s.prompt.strip():
            add("prompt", "does not say what to do")
    if s.type == "action":
        t = tools.available().get(s.tool)
        if not t:
            add("tool", "has no action. Pick one" if not s.tool else "uses a tool that is not there any more")
        else:
            for name in t.spec()["input_schema"].get("required", []):
                if not s.args.get(name, "").strip():
                    add(f"args.{name}", f"needs a value for “{name.replace('_', ' ')}”")
    if s.type == "condition":
        if not s.var:
            add("var", "has nothing to look at. Pick a variable")
        if s.op not in OPS:
            add("op", "has no comparison")
        elif s.op not in ("empty", "not_empty") and not s.value.strip():
            add("value", "has nothing to compare with")
        if not g.after(s.id):
            add("", "leads nowhere. Link Yes or No to a step")
    if s.type == "loop":
        if not s.items:
            add("items", "has no list to go through. Pick a variable")
        each, rest = g.after(s.id, "each"), g.after(s.id, "next")
        if not each:
            add("", "has no step to repeat. Link “Each” to a step")
        elif g.reach(each) & g.reach(rest):
            add("", "repeats a step that also comes after it. Keep the two paths apart")
    if s.type == "variable" and not s.value.strip():
        add("value", "has no value")
    if s.type == "subflow":
        if not s.workflow:
            add("workflow", "has no workflow. Pick one")
        elif not (inner := _latest(s.workflow, s.version)):
            add("workflow", "uses a workflow or version that was deleted")
        elif own and _calls(s.workflow, s.version, own):
            add("workflow", "leads back to this workflow, so it would never end")
        elif check(inner, s.workflow, deep=False):
            add("workflow", "uses a workflow that has problems itself. Open it and check it")
    if s.type == "approval":
        if not s.text.strip():
            add("text", "does not say what it asks")
        if not 1 <= s.minutes <= 1440:
            add("minutes", "needs a time between 1 minute and 24 hours")
    name = {"variable": s.var, "loop": s.item}.get(
        s.type, s.save if s.type in ("assistant", "action", "subflow") else ""
    )
    needed = s.type in ("variable", "loop")
    if (needed or name) and not NAME.fullmatch(name):
        add(
            {"variable": "var", "loop": "item"}.get(s.type, "save"),
            "needs a variable name of small letters, digits and _, such as week_summary",
        )
    return out


def check(g: Graph, own: str = "", deep: bool = True) -> list[dict[str, str]]:
    """Every problem, with the step it belongs to."""
    out: list[dict[str, str]] = []

    def add(step: str, field: str, text: str) -> None:
        out.append({"step": step, "field": field, "text": text})

    ids = [s.id for s in g.steps]
    if len(set(ids)) != len(ids) or any(k.source not in ids or k.target not in ids for k in g.links):
        return [
            {
                "step": "",
                "field": "",
                "text": "The workflow is damaged: a link points at a step that is missing",
            }
        ]
    starts = [s for s in g.steps if s.type == "trigger"]
    if len(starts) != 1:
        add(
            starts[1].id if starts else "",
            "",
            "is a second start. A workflow has only one" if starts else "The workflow needs a trigger step",
        )
        return out
    if len(g.steps) == 1:
        add("", "", "Add a first step")
    ordered = g.order()
    for s in g.steps:
        if s.id not in ordered:
            looping = s.id in g.reach(g.after(s.id))
            if looping:
                add(s.id, "", "is part of a circle. Use a Loop step to repeat something")
    known = g.reach([starts[0].id])
    for k in g.links:
        if g.step(k.target).type == "trigger":
            add(k.source, "", "leads back to the trigger")
        if k.port not in PORTS.get(g.step(k.source).type, ("next",)):
            add(k.source, "", "has a link from a place that does not exist")
    for s in g.steps:
        if s.id not in known:
            add(s.id, "", "is not connected. Link a step to it")
        if deep or s.type != "subflow":
            for field, text in _step_problems(g, s, own):
                add(s.id, field, text)
        before = {v for o in g.steps if o.id != s.id and s.id in g.reach(g.after(o.id)) for v in sets(o)}
        for field, var in used(s):
            if var not in before:
                add(s.id, field, f"uses “{var}”, but no earlier step sets it")
    return out


def trigger_words(t: Trigger) -> str:
    if t.kind == "schedule":
        try:
            start = parse_local(t.start_local)
        except ValueError:
            return "Schedule"
        words = (
            repeat_words(t.repeat.model_dump(mode="json"))
            if t.repeat
            else f"once on {start:%a} {start.day} {start:%b}"
        )
        return (
            f"{words} {start:%H:%M}".capitalize()
            if not t.repeat
            else f"{words[0].upper()}{words[1:]} {start:%H:%M}"
        )
    if t.kind == "file":
        return f"When a file changes in {t.folder}" + (
            f" ({t.pattern})" if t.pattern not in ("", "*") else ""
        )
    if t.kind == "inbox":
        return "When a new mail arrives" + (f" about “{t.title}”" if t.title else "")
    if t.kind == "event":
        return f"When “{t.title}” {t.when}"
    name = db.scalar("SELECT name FROM workflows WHERE id=?", t.workflow) if t.workflow else ""
    return f"When “{name or '?'}” ends"


def words(s: Step) -> str:
    """One line that says what the step does."""
    if s.type == "trigger":
        return " or ".join(trigger_words(t) for t in s.triggers if t.on) or "Only when you start it"
    if s.type == "assistant":
        return s.prompt or "Nothing to do yet"
    if s.type == "action":
        t = tools.available().get(s.tool)
        return t.label if t else "No action yet"
    if s.type == "condition":
        return f"{s.var or '?'} {OPS.get(s.op, '?')}{f' {s.value}' if s.op not in ('empty', 'not_empty') else ''}?"
    if s.type == "loop":
        return f"For each {s.item} in {s.items or '?'}"
    if s.type == "variable":
        return f"{s.var or '?'} = {s.value or '?'}"
    if s.type == "subflow":
        name = db.scalar("SELECT name FROM workflows WHERE id=?", s.workflow) if s.workflow else ""
        return f"{name or 'No workflow yet'} ({f'v{s.version}' if s.version else 'newest'})"
    if s.type == "approval":
        return f"{s.text or 'Ask me'} · {s.minutes} min, then {'stop' if s.otherwise == 'stop' else 'skip'}"
    return "Done"


def as_text(g: Graph) -> str:
    """The whole workflow in words, one thing per line, so two versions can be compared."""
    order = [s for s in g.order() if s in {x.id for x in g.steps}]
    number = {s: i + 1 for i, s in enumerate(order)}
    names = {"next": "then", "yes": "yes", "no": "no", "each": "each"}
    out = []
    for step_id in order:
        s = g.step(step_id)
        out.append("trigger" if s.type == "trigger" else f"step {number[step_id]} · {NAMES[s.type].lower()}")
        out += (
            [f"  {trigger_words(t)}{'' if t.on else ' (off)'}" for t in s.triggers]
            if s.type == "trigger" and s.triggers
            else ["  " + words(s).replace("\n", "\n  ")]
        )
        if s.type == "assistant":
            out.append(f"  done by {db.scalar('SELECT name FROM assistants WHERE id=?', s.assistant) or '?'}")
        out += [
            f"  {k.replace('_', ' ')}: {v}".replace("\n", "\n  ")
            for k, v in s.args.items()
            if v and s.type == "action"
        ]
        if s.type in ("assistant", "action", "subflow") and s.save:
            out.append(f"  result in {s.save}")
        out += [
            f"  {names[k.port]} → step {number[k.target]}"
            for k in g.links
            if k.source == step_id and k.target in number
        ]
    return "\n".join(out)
