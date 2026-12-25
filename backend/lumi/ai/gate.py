"""Every action of an assistant passes here: checked, decided, done and written to the audit log."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from pydantic import ValidationError

from ..errors import ApiError
from ..features import audit
from . import tools
from .gateway import Ctx

Cards = Callable[[dict[str, Any]], None]


@dataclass
class Outcome:
    text: str
    ok: bool
    card: dict[str, Any] | None = None
    undo: dict[str, Any] | None = None


def _who(ctx: Ctx) -> str:
    return ctx.assistant or "Lumi"


async def perform(
    tool: tools.Tool, raw: dict[str, Any], ctx: Ctx, on_card: Cards = lambda _: None
) -> Outcome:
    try:
        args = tool.args.model_validate(raw)
    except ValidationError as e:
        problems = "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors())
        return Outcome(f"The input is not valid: {problems}", False)
    base = {
        "icon": tool.icon,
        "title": tool.label,
        "text": "",
        "link": "",
        "action": "",
        "status": "running",
        "tool": tool.name,
    }
    try:
        base["title"] = tool.say(args) or tool.label
        on_card(base)
        done = await tool.call(args, ctx)
    except (ApiError, ValueError) as e:
        why = f"{e.message} {e.hint}".strip() if isinstance(e, ApiError) else str(e)
        card = {**base, "status": "failed", "text": why}
        on_card(card)
        audit.write(_who(ctx), base["title"], "Failed", detail=why)
        return Outcome(f"This did not work: {why}", False, card)
    card = {**base, **(done.card or {}), "status": "done"}
    on_card(card)
    audit.write(_who(ctx), base["title"], "Allowed", link=card["link"])
    return Outcome(done.text, True, card, done.undo)
