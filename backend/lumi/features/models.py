"""The models: prices, the default, the fallback order, and an honest check before anything changes."""

from __future__ import annotations

import asyncio
import time
from typing import Any

from fastapi import APIRouter
from langchain_core.messages import HumanMessage
from pydantic import BaseModel

from .. import clock, config, db
from ..ai import gateway, models
from ..errors import ApiError, invalid
from . import audit

router = APIRouter()
CHECK_SECONDS = 20


def _status(model_id: str) -> dict[str, Any]:
    if not gateway.ready():
        return {"status": "no_key", "why": "No API key in .env", "at": None}
    return db.get_kv(f"model_check:{model_id}", {"status": "unknown", "why": "Not checked yet", "at": None})


def _remember(model_id: str, ok: bool, why: str = "") -> None:
    db.set_kv(
        f"model_check:{model_id}",
        {"status": "available" if ok else "unavailable", "why": why, "at": clock.iso()},
    )


def public(m: models.Model, order: list[str]) -> dict[str, Any]:
    return {
        "id": m.id, "label": m.label, "provider": "Anthropic", "input_nano": m.input * 1_000_000, "output_nano": m.output * 1_000_000, "context": m.context,
        "long_from": m.long_from, "long_input_nano": m.long_input * 1_000_000, "long_output_nano": m.long_output * 1_000_000,
        "place": order.index(m.id) if m.id in order else None, **_status(m.id),
    }  # fmt: skip


@router.get("/models")
def list_models() -> dict[str, Any]:
    order = models.order()
    items = sorted(
        (public(m, order) for m in models.CATALOG), key=lambda m: (m["place"] is None, m["place"] or 0)
    )
    return {"items": items, "timeout": config.current.get("model_timeout")}


async def _test_call(model_id: str) -> tuple[bool, str]:
    """A real, tiny question. Booked like every other call."""
    started = time.monotonic()
    ctx = gateway.Ctx("check")
    try:
        llm = gateway.factory(model_id, 1000)
        answer = await asyncio.wait_for(
            llm.ainvoke([HumanMessage("Answer with the word ok.")]), CHECK_SECONDS
        )
        if answer.response_metadata.get("stop_reason") == "refusal":
            raise gateway.Refused("The model declined to answer")
        gateway._book(ctx, model_id, "ok", started, dict(getattr(answer, "usage_metadata", None) or {}))
        return True, f"answered in {time.monotonic() - started:.1f} s"
    except Exception as e:
        why = f"No answer after {CHECK_SECONDS} s" if isinstance(e, TimeoutError) else gateway.reason(e)
        gateway._book(ctx, model_id, "failed", started, None, why)
        return False, why


class Choice(BaseModel):
    model: str


@router.post("/models/default")
async def set_default(data: Choice) -> dict[str, Any]:
    """Checks the model first. When it does not work, the default stays and the answer says what was tried."""
    m = models.BY_ID.get(data.model)
    old = models.order()
    checks = [{"label": "Model exists in the list", "ok": m is not None, "detail": ""}]
    if m:
        if not gateway.ready():
            ok, detail = False, "there is no API key in .env"
        else:
            ok, detail = await _test_call(m.id)
            _remember(m.id, ok, "" if ok else detail)
        checks += [
            {"label": "Test call", "ok": ok, "detail": detail},
            {
                "label": "Price known",
                "ok": True,
                "detail": f"${m.input / 1000:g} in, ${m.output / 1000:g} out per 1M tokens",
            },
        ]
    done = all(c["ok"] for c in checks)
    if done and m:
        db.set_kv("model_order", [m.id, *(x for x in old if x != m.id)])
        audit.write("You", f"Make {m.id} the default model", "Allowed", detail=f"Before: {old[0]}")
    return {"ok": done, "checks": checks, "default": models.order()[0]}


class Order(BaseModel):
    models: list[str]


@router.put("/models/order")
def set_order(data: Order) -> dict[str, Any]:
    """The fallbacks after the default. The default itself only changes after a check."""
    if not data.models or data.models[0] != models.order()[0]:
        raise invalid("models", "The default model comes first. Change it with “Make default”")
    if len(set(data.models)) != len(data.models) or any(m not in models.BY_ID for m in data.models):
        raise invalid("models", "Unknown model")
    db.set_kv("model_order", data.models)
    audit.write("You", "Change the fallback order", "Allowed", detail=", ".join(data.models))
    return list_models()


@router.post("/models/refresh")
async def refresh() -> dict[str, Any]:
    """Asks Anthropic which models this key may use."""
    if not gateway.ready():
        raise ApiError(
            400,
            "no_key",
            "There is no Anthropic API key yet.",
            "Add ANTHROPIC_API_KEY to .env and restart Lumi.",
        )
    try:
        found = await asyncio.wait_for(available_ids(), CHECK_SECONDS)
    except Exception as e:
        raise ApiError(
            502, "provider", f"The list could not be loaded: {gateway.reason(e)}.", "Try again in a moment."
        ) from None
    for m in models.CATALOG:
        _remember(m.id, m.id in found, "" if m.id in found else "Not offered for your key")
    return list_models()


async def available_ids() -> set[str]:
    from anthropic import AsyncAnthropic

    async with AsyncAnthropic(api_key=config.current.api_key, max_retries=1) as client:
        return {m.id async for m in client.models.list(limit=100)}
