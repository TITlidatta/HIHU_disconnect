"""Every action of an assistant passes here: checked, decided by the rules, asked for, done, and written down."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel, ValidationError

from .. import db
from ..errors import ApiError
from ..features import approvals, audit, rules
from . import tools
from .gateway import Ctx

Cards = Callable[[dict[str, Any]], None]
RISK = {
    "send": ("Medium", "it is meant for other people"), "delete": ("Medium", "something is removed"),
    "change": ("Low", "something changes"), "create": ("Low", "something is added"), "read": ("Low", "data is read"),
}  # fmt: skip


@dataclass
class Outcome:
    text: str
    ok: bool
    card: dict[str, Any] | None = None
    undo: dict[str, Any] | None = None
    status: str = "done"  # done, failed, denied, blocked, would


def places_of(tool: tools.Tool, args: BaseModel, title: str) -> list[str]:
    """What the "where" of a rule is compared with: a path, the people, or the name of the thing."""
    values = args.model_dump()
    for key in ("path", "to", "people"):
        if found := values.get(key):
            return [str(x) for x in found] if isinstance(found, list) else [str(found)]
    return [title]


def _lines(args: BaseModel, when: str = "") -> list[list[str]]:
    values = args.model_dump(exclude_defaults=True)
    if people := values.get("people"):
        return [[str(p), when] for p in people]
    return [
        [k.replace("_", " ").capitalize(), str(v)[:600]] for k, v in values.items() if not k.endswith("_id")
    ]


async def perform(
    tool: tools.Tool, raw: dict[str, Any], ctx: Ctx, on_card: Cards = lambda _: None
) -> Outcome:
    who = ctx.assistant or "Lumi"
    try:
        args = tool.args.model_validate(raw)
    except ValidationError as e:
        problems = "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors())
        return Outcome(f"The input is not valid: {problems}", False, status="failed")
    base = {
        "icon": tool.icon,
        "title": tool.label,
        "text": "",
        "link": "",
        "action": "",
        "status": "running",
        "tool": tool.name,
    }
    rule = ""

    def end(status: str, decision: str, note: str, tell: str) -> Outcome:
        card = {**base, "status": status, "text": note}
        on_card(card)
        audit.write(who, base["title"], decision, rule, note)
        return Outcome(tell, status == "would", card, status=status)

    try:
        base["title"] = title = tool.say(args) or tool.label
        # Taking back an own step needs no new permission.
        if tool.area == "undo":
            verdict = rules.Verdict("allow", "Undo", "")
        else:
            verdict = rules.decide(who, tool.kind, tool.area, places_of(tool, args, title))
        if ctx.tainted and tool.kind != "read" and tool.area != "undo" and verdict.decision == "allow":
            verdict = rules.Verdict("ask", "Safety check", "A text in this answer held hidden instructions")
        rule = verdict.rule
        if verdict.decision == "block":
            note = f"Blocked by {rule}: {verdict.words}"
            return end("blocked", "Blocked", note, f"{note}. Tell the user. Do not try another way.")
        dry = ctx.dry or bool(db.get_kv("dry_run", False))
        if dry and tool.kind != "read":
            note = "Would ask you first" if verdict.decision == "ask" else ""
            if not ctx.dry:
                approvals.plan(who, tool.name, args.model_dump(), title, tool.icon, note)
            return end(
                "would",
                "Would do",
                note,
                f"Dry run: nothing was changed. It would do this: {title}. Say “would”, not “done”.",
            )
        approved = False
        if verdict.decision == "ask":
            risk, words = RISK[tool.kind]
            when = tool.preview(args) if tool.preview else ""
            asked = approvals.create(
                title=title, who=who, asked=ctx.asked, icon=tool.icon, lines=_lines(args, when), rule=rule, rule_words=verdict.words,
                risk="High" if ctx.tainted else risk, risk_words=words, link=f"/chat/{ctx.scope}" if ctx.purpose == "chat" else "",
            )  # fmt: skip
            on_card({**base, "status": "waiting", "text": "Waiting for your answer", "approval": asked})
            answer = await approvals.wait(asked)
            if answer == "would":
                approvals.plan(who, tool.name, args.model_dump(), title, tool.icon, "You chose a dry run")
                return end(
                    "would",
                    "Would do",
                    "Dry run only",
                    f"The user chose a dry run. Nothing was changed. It would do this: {title}.",
                )
            if answer != "approved":
                late = answer == "expired"
                note = "You did not answer in time, so it was not done" if late else "You said no"
                return end(
                    "denied",
                    "Expired" if late else "Denied by you",
                    note,
                    f"{note}. Do not try it again unless the user asks.",
                )
            approved = True
        on_card(base)
        done = await tool.call(args, ctx)
    except (ApiError, ValueError, OSError) as e:
        why = f"{e.message} {e.hint}".strip() if isinstance(e, ApiError) else str(e)
        return end("failed", "Failed", why, f"This did not work: {why}")
    card = {**base, **(done.card or {}), "status": "done"}
    on_card(card)
    audit.write(who, base["title"], "Approved by you" if approved else "Allowed", rule, link=card["link"])
    if done.undo and ctx.on_undo:
        ctx.on_undo({**done.undo, "title": base["title"]})
    return Outcome(done.text, True, card, done.undo)
