"""A model that follows a script. No test needs a key or the internet."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from collections.abc import AsyncIterator, Callable, Iterator
from typing import Any

import numpy as np
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult

USAGE = {"input_tokens": 100, "output_tokens": 20, "total_tokens": 120}


class Script:
    """`say` answers with a text, a list of tool calls [(name, args)], an exception, or a dict for a fixed form."""

    def __init__(self, *steps: Any, delay: float = 0.0) -> None:
        self.steps, self.delay = list(steps), delay
        self.seen: list[list[BaseMessage]] = []
        self.models: list[str] = []
        self.answer: Callable[[list[BaseMessage], str], Any] | None = None

    def next(self, messages: list[BaseMessage], model: str) -> Any:
        self.seen.append(messages)
        self.models.append(model)
        if self.answer:
            return self.answer(messages, model)
        return self.steps.pop(0) if self.steps else "Done."

    def __call__(self, model: str, max_tokens: int) -> FakeModel:
        return FakeModel(script=self, name_=model)


class FakeModel(BaseChatModel):
    script: Any
    name_: str
    form: Any = None

    @property
    def _llm_type(self) -> str:
        return "fake"

    def bind_tools(self, tools: Any, **_: Any) -> FakeModel:  # type: ignore[override]
        for t in tools:
            json.dumps(t)
            assert t["description"] and t["input_schema"]["type"] == "object"
        return self

    def with_structured_output(self, schema: Any, **_: Any) -> Any:  # type: ignore[override]
        return Form(self, schema)

    def _generate(self, messages: list[BaseMessage], *_: Any, **__: Any) -> ChatResult:
        step = self.script.next(messages, self.name_)
        if isinstance(step, Exception):
            raise step
        return ChatResult(
            generations=[
                ChatGeneration(
                    message=AIMessage(
                        str(step), usage_metadata=USAGE, response_metadata={"stop_reason": "end_turn"}
                    )
                )
            ]
        )

    def _stream(self, *_: Any, **__: Any) -> Iterator[ChatGenerationChunk]:
        raise NotImplementedError

    async def _astream(
        self, messages: list[BaseMessage], *_: Any, **__: Any
    ) -> AsyncIterator[ChatGenerationChunk]:
        step = self.script.next(messages, self.name_)
        broken = None
        if isinstance(step, tuple):  # (text so far, then this error)
            step, broken = step
        if isinstance(step, Exception):
            raise step
        calls = []
        if isinstance(step, list):
            calls = [
                {"name": n, "args": json.dumps(a), "id": f"t{len(self.script.seen)}{i}", "index": i}
                for i, (n, a) in enumerate(step)
            ]
            step = ""
        for word in [w + " " for w in step.split(" ")][:-1] + [step.split(" ")[-1]]:
            if self.script.delay:
                await asyncio.sleep(self.script.delay)
            yield ChatGenerationChunk(message=AIMessageChunk(content=word))
        if broken:
            raise broken
        yield ChatGenerationChunk(
            message=AIMessageChunk(content="", tool_call_chunks=calls, usage_metadata=USAGE, response_metadata={"stop_reason": "tool_use" if calls else "end_turn"})
        )  # fmt: skip


class Form:
    def __init__(self, model: FakeModel, schema: Any) -> None:
        self.model, self.schema = model, schema

    async def ainvoke(self, messages: list[BaseMessage]) -> dict[str, Any]:
        step = self.model.script.next(messages, self.model.name_)
        if isinstance(step, Exception):
            raise step
        raw = AIMessage("", usage_metadata=USAGE, response_metadata={"stop_reason": "end_turn"})
        return {
            "raw": raw,
            "parsed": self.schema.model_validate(step) if isinstance(step, dict) else None,
            "parsing_error": None,
        }


def fake_vectors(texts: list[str]) -> np.ndarray:
    """Words hashed into a vector: same words, near vectors. No model file is needed."""
    out = np.zeros((len(texts), 256), np.float32)
    for i, t in enumerate(texts):
        for w in re.findall(r"\w+", t.lower()):
            out[i, int(hashlib.md5(w.encode()).hexdigest(), 16) % 256] += 1
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
