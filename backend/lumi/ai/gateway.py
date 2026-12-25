"""The one door to the models. Hides personal details, falls back to the next model, counts every cent,
and writes one row per try, also for tries that failed."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import Any, TypeVar

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    SystemMessage,
    message_chunk_to_message,
)
from pydantic import BaseModel

from .. import clock, config, db
from ..errors import ApiError
from . import models
from .pii import Masker, StreamUnmasker

T = TypeVar("T", bound=BaseModel)
MAX_TOKENS = 16_000


@dataclass
class Ctx:
    """Who asks and for what. Every call is booked on this."""

    purpose: str
    assistant: str = ""
    scope: str = ""  # stand-ins for personal details stay the same within one scope
    message_id: str = ""
    run_id: str = ""
    workflow_id: str = ""
    model: str = ""
    dry: bool = False
    asked: str = ""  # what the user wrote, shown when an action needs a yes
    on_undo: Callable[[dict[str, Any]], None] | None = None  # a workflow remembers how to take steps back
    tainted: bool = False  # a text from outside held hidden instructions


class NoModel(ApiError):
    def __init__(self, tries: list[dict[str, str]]) -> None:
        super().__init__(
            502, "all_models_failed", "None of the models answered.",
            "Check your internet connection and the key in .env, then try again.", tries=tries,
        )  # fmt: skip


class Dropped(Exception):
    """The model stopped in the middle of an answer. The text so far was already shown."""


class Refused(Exception):
    pass


def real_model(model_id: str, max_tokens: int) -> BaseChatModel:
    from langchain_anthropic import ChatAnthropic

    return ChatAnthropic(
        model=model_id, max_tokens=max_tokens, api_key=config.current.api_key,
        timeout=config.current.get("model_timeout"), max_retries=1, stream_usage=True,
    )  # fmt: skip


# Tests replace this with a fake, so no test needs a key or the internet.
factory: Callable[[str, int], BaseChatModel] = real_model


def ready() -> bool:
    return bool(config.current.api_key)


def reason(e: BaseException) -> str:
    """Why a try failed, in plain words. Never the raw text: it could hold private data."""
    name, status = type(e).__name__, getattr(e, "status_code", None)
    if isinstance(e, Refused):
        return str(e) or "The model declined to answer"
    if isinstance(e, TimeoutError) or "Timeout" in name:
        return f"No answer within {config.current.get('model_timeout')} s"
    known = {401: "The API key was not accepted", 403: "The key may not use this model", 404: "This model is not available for your key",
             400: "The request was not accepted", 413: "The request is too long", 429: "Too many requests or no credit left", 529: "The model is overloaded"}  # fmt: skip
    if status in known:
        return known[status]
    if status and status >= 500:
        return "The provider had an error"
    return (
        "Could not reach the provider"
        if "Connect" in name or isinstance(e, OSError)
        else f"Unexpected answer ({name})"
    )


def text_of(message: BaseMessage) -> str:
    if isinstance(message.content, str):
        return message.content
    return "".join(
        b if isinstance(b, str) else b.get("text", "") if b.get("type") == "text" else ""
        for b in message.content
    )


def _hide(messages: Sequence[BaseMessage], masker: Masker) -> list[BaseMessage]:
    out: list[BaseMessage] = []
    for m in messages:
        # Answers inside a tool loop go back exactly as they came: they already hold stand-ins.
        if isinstance(m, AIMessage) and m.response_metadata:
            out.append(m)
        elif isinstance(m.content, str):
            out.append(m.model_copy(update={"content": masker.mask(m.content)}))
        else:
            blocks = [
                {**b, "text": masker.mask(b["text"])} if isinstance(b, dict) and "text" in b else b
                for b in m.content
            ]
            out.append(m.model_copy(update={"content": blocks}))
    return out


def _book(ctx: Ctx, model: str, status: str, started: float, usage: dict[str, Any] | None, error: str = "", text: str = "", sent: str = "") -> dict[str, Any]:  # fmt: skip
    estimated = not usage and status in ("stopped", "dropped")
    if estimated:
        # The provider only reports usage at the end. An unfinished answer is estimated and marked so.
        usage = {"input_tokens": len(sent) // 4, "output_tokens": max(1, len(text) // 4)}
    usage = usage or {}
    row = {
        "id": db.new_id("k"), "at": clock.iso(), "purpose": ctx.purpose, "assistant": ctx.assistant, "message_id": ctx.message_id,
        "run_id": ctx.run_id, "workflow_id": ctx.workflow_id, "model": model, "status": status, "error": error,
        "input_tokens": int(usage.get("input_tokens") or 0), "output_tokens": int(usage.get("output_tokens") or 0),
        "cost_nano": models.cost(model, usage), "ms": int((time.monotonic() - started) * 1000), "estimated": estimated,
    }  # fmt: skip
    db.insert("calls", **row)
    db.bump("calls")
    return row


def _check_limits(ctx: Ctx) -> None:
    if not ready():
        raise ApiError(
            400, "no_key", "There is no Anthropic API key yet.",
            "Add ANTHROPIC_API_KEY to the .env file and restart Lumi. Everything without AI keeps working.",
        )  # fmt: skip
    if ctx.assistant:
        limit = round(config.current.get("daily_limit") * 1e9)
        if spent_today(ctx.assistant) >= limit:
            raise ApiError(
                429, "daily_limit", f"This assistant reached its limit of ${limit / 1e9:.2f} for today.",
                "Raise the daily limit in Settings, or carry on tomorrow.",
            )  # fmt: skip


def spent_today(assistant: str = "") -> int:
    from ..features.tasks import today_ends

    since = clock.iso(clock.parse(today_ends()) - timedelta(days=1))
    extra, args = (" AND assistant=?", [assistant]) if assistant else ("", [])
    return db.scalar(f"SELECT COALESCE(SUM(cost_nano),0) FROM calls WHERE at>=?{extra}", since, *args)


def _log_hidden(ctx: Ctx, masker: Masker, sent: Sequence[BaseMessage]) -> None:
    if masker.hidden:
        last = next((text_of(m) for m in reversed(sent) if not isinstance(m, (SystemMessage, AIMessage))), "")
        db.insert(
            "privacy_log", id=db.new_id("v"), at=clock.iso(), purpose=ctx.purpose, assistant=ctx.assistant, scope=masker.scope,
            text=last[:4000], counts=dict(masker.hidden),
        )  # fmt: skip
        db.bump("privacy")
        masker.hidden.clear()


async def stream(
    messages: Sequence[BaseMessage],
    ctx: Ctx,
    *,
    tools: Sequence[dict[str, Any]] = (),
    on_text: Callable[[str], None] = lambda _: None,
    masker: Masker | None = None,
    max_tokens: int = MAX_TOKENS,
) -> tuple[AIMessage, list[dict[str, Any]]]:
    """One answer, streamed. Returns the message as the model wrote it (with stand-ins) and the booked tries."""
    _check_limits(ctx)
    masker = masker or Masker(ctx.scope or db.new_id("s"))
    sent = _hide(messages, masker)
    _log_hidden(ctx, masker, sent)
    wire = "".join(text_of(m) for m in sent)
    calls: list[dict[str, Any]] = []
    limit = config.current.get("model_timeout")
    for model_id in models.order(ctx.model):
        started, whole, shown, out = time.monotonic(), None, "", StreamUnmasker(masker)
        stream_ = None
        try:
            llm: Any = factory(model_id, max_tokens)
            stream_ = (llm.bind_tools(list(tools)) if tools else llm).astream(sent)
            while True:
                try:
                    chunk: AIMessageChunk = await asyncio.wait_for(anext(stream_), limit)
                except StopAsyncIteration:
                    break
                whole = chunk if whole is None else whole + chunk
                if piece := out.feed(text_of(chunk)):
                    shown += piece
                    on_text(piece)
            if whole is None:
                raise Refused("The model sent an empty answer")
            stop = whole.response_metadata.get("stop_reason")
            if stop == "refusal":
                raise Refused("The model declined to answer this")
            if stop == "schema_enforcement_failed":
                raise Refused("The model's answer did not fit the expected form")
            if rest := out.rest():
                on_text(rest)
            calls.append(
                _book(ctx, model_id, "ok", started, dict(whole.usage_metadata or {}), text=shown, sent=wire)
            )
            done = message_chunk_to_message(whole)
            assert isinstance(done, AIMessage)
            done.response_metadata = {**whole.response_metadata, "model_name": model_id}
            return done, calls
        except asyncio.CancelledError:
            _book(ctx, model_id, "stopped", started, _usage(whole), "Stopped by you", shown, wire)
            raise
        except Exception as e:
            why = reason(e)
            status = "dropped" if shown else "failed"
            calls.append(
                _book(ctx, model_id, status, started, _usage(whole), why, shown, wire if shown else "")
            )
            if shown:
                raise Dropped(why) from e
        finally:
            if stream_ is not None:
                await stream_.aclose()
    raise NoModel([{"model": c["model"], "reason": c["error"]} for c in calls])


def _usage(whole: AIMessageChunk | None) -> dict[str, Any] | None:
    usage = dict(whole.usage_metadata) if whole is not None and whole.usage_metadata else None
    return usage if usage and usage.get("output_tokens") else None


async def structured(
    schema: type[T], messages: Sequence[BaseMessage], ctx: Ctx, *, max_tokens: int = MAX_TOKENS
) -> T:
    """An answer in a fixed form. A model whose answer does not fit counts as failed and the next one is tried."""
    _check_limits(ctx)
    masker = Masker(ctx.scope or db.new_id("s"))
    sent = _hide(messages, masker)
    _log_hidden(ctx, masker, sent)
    tries = []
    for model_id in models.order(ctx.model):
        started = time.monotonic()
        usage: dict[str, Any] = {}
        try:
            llm: Any = factory(model_id, max_tokens)
            ask = llm.with_structured_output(schema, method="json_schema", include_raw=True).ainvoke(sent)
            got = await asyncio.wait_for(ask, config.current.get("model_timeout") * 3)
            usage = dict(getattr(got["raw"], "usage_metadata", None) or {})
            if got["raw"].response_metadata.get("stop_reason") in ("refusal", "schema_enforcement_failed"):
                raise Refused("The model declined to answer this")
            if got["parsed"] is None:
                raise Refused("The model's answer did not fit the expected form")
            value = schema.model_validate(masker.deep(got["parsed"].model_dump(), masker.unmask))
            _book(ctx, model_id, "ok", started, usage)
            return value
        except asyncio.CancelledError:
            _book(ctx, model_id, "stopped", started, usage, "Stopped by you")
            raise
        except Exception as e:
            _book(ctx, model_id, "failed", started, usage, why := reason(e))
            tries.append({"model": model_id, "reason": why})
    raise NoModel(tries)
