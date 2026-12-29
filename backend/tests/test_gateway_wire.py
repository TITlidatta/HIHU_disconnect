"""The real OpenAI client against a small local server: what is sent, and how the answers are read."""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import HumanMessage, ToolMessage
from pydantic import BaseModel

from lumi import config, db
from lumi.ai import agent, gateway, tools
from lumi.features import ask, documents, meetings, memory, presentations, quality
from lumi.features import models as model_routes

REAL = gateway.real_model  # before the fixtures lock it away
USAGE = {"prompt_tokens": 1000, "completion_tokens": 10, "total_tokens": 1010, "prompt_tokens_details": {"cached_tokens": 900}}  # fmt: skip
FORMS = [
    v
    for m in (ask, documents, meetings, memory, presentations, quality)
    for v in vars(m).values()
    if isinstance(v, type) and issubclass(v, BaseModel) and v.__module__ == m.__name__
]


class Wire:
    def __init__(self) -> None:
        self.seen: list[dict[str, Any]] = []
        self.headers: list[dict[str, str]] = []
        self.steps: list[tuple[dict[str, Any], str]] = []  # (message, finish reason)


@pytest.fixture
def wire(api: TestClient, monkeypatch: pytest.MonkeyPatch) -> Iterator[Wire]:
    w = Wire()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_: Any) -> None: ...

        def reply(self, body: bytes, kind: str = "application/json") -> None:
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:
            ids = ["@anthropic/claude-opus-5-6", "@anthropic/claude-haiku-5-5"]
            data = [{"id": i, "object": "model", "created": 0, "owned_by": "x"} for i in ids]
            self.reply(json.dumps({"object": "list", "data": data}).encode())

        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            w.seen.append(body)
            w.headers.append({**{k.lower(): v for k, v in self.headers.items()}, "path": self.path})
            message, finish = w.steps.pop(0)
            base = {"id": "c1", "created": 0, "model": body["model"]}
            if not body.get("stream"):
                choice = {"index": 0, "message": {"role": "assistant", **message}, "finish_reason": finish}
                self.reply(json.dumps({**base, "object": "chat.completion", "choices": [choice], "usage": USAGE}).encode())  # fmt: skip
                return
            base["object"] = "chat.completion.chunk"
            parts = [
                {**base, "choices": [{"index": 0, "delta": message, "finish_reason": None}]},
                {**base, "choices": [{"index": 0, "delta": {}, "finish_reason": finish}]},
                {**base, "choices": [], "usage": USAGE},
            ]
            events = [f"data: {json.dumps(p)}\n\n" for p in parts] + ["data: [DONE]\n\n"]
            self.reply("".join(events).encode(), "text/event-stream")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(config, "AI_URL", f"http://127.0.0.1:{server.server_port}/v1")
    monkeypatch.setattr(gateway, "factory", REAL)
    yield w
    server.shutdown()
    server.server_close()


async def test_stream_with_tools_and_the_way_back(wire: Wire) -> None:
    call = {
        "index": 0,
        "id": "t1",
        "type": "function",
        "function": {"name": "find", "arguments": '{"q": "x"}'},
    }
    wire.steps = [({"content": "", "tool_calls": [call]}, "tool_calls"), ({"content": "Found"}, "stop")]
    specs = [t.spec() for t in tools.available().values()]
    messages: list[Any] = [agent.system("Helper", "Help."), HumanMessage("Find x")]
    first, calls = await gateway.stream(messages, gateway.Ctx("chat"), tools=specs)
    assert first.tool_calls[0]["name"] == "find" and first.tool_calls[0]["args"] == {"q": "x"}
    assert calls[0]["cost_nano"] == 100 * 4000 + 900 * 200 + 10 * 20000
    second, _ = await gateway.stream(
        [*messages, first, ToolMessage("one", tool_call_id="t1")], gateway.Ctx("chat"), tools=specs
    )
    assert gateway.text_of(second) == "Found" and second.response_metadata["finish_reason"] == "stop"
    sent = wire.seen[1]
    assert wire.headers[0]["path"] == "/v1/chat/completions"
    assert wire.headers[0]["authorization"] == "Bearer test-key"
    assert sent["model"] == "@anthropic/claude-opus-5-6"
    assert [m["role"] for m in sent["messages"]] == ["system", "user", "assistant", "tool"]
    assert len(sent["tools"]) == len(specs) and all(t["function"]["parameters"] for t in sent["tools"])


async def test_refusal_falls_back_to_the_next_model(wire: Wire) -> None:
    wire.steps = [({"content": ""}, "content_filter"), ({"content": "Yes"}, "stop")]
    _, calls = await gateway.stream([HumanMessage("Hi")], gateway.Ctx("chat"))
    assert [(c["model"], c["status"]) for c in calls] == [
        ("claude-opus-5-6", "failed"),
        ("claude-sonnet-5-5", "ok"),
    ]


async def test_an_answer_cut_by_the_length_limit_is_dropped(wire: Wire) -> None:
    wire.steps = [({"content": "Half"}, "length")]
    with pytest.raises(gateway.Dropped):
        await agent.run([HumanMessage("Hi")], [], gateway.Ctx("chat"), agent.Reporter())


async def test_fixed_form(wire: Wire) -> None:
    class Answer(BaseModel):
        n: int

    wire.steps = [({"content": '{"n": 3}'}, "stop")]
    assert (await gateway.structured(Answer, [HumanMessage("Three")], gateway.Ctx("x"))).n == 3
    assert wire.seen[0]["response_format"]["type"] == "json_schema"
    assert db.scalar("SELECT input_tokens FROM calls ORDER BY rowid DESC LIMIT 1") == 1000


@pytest.mark.parametrize("form", FORMS, ids=lambda f: f"{f.__module__.split('.')[-1]}.{f.__name__}")
async def test_every_form_can_be_sent(wire: Wire, form: type[BaseModel]) -> None:
    wire.steps = [({"content": "{}"}, "stop")] * 3
    try:
        await gateway.structured(form, [HumanMessage("x")], gateway.Ctx("x"))
    except gateway.NoModel:
        pass  # {} does not fit most forms; what counts is that the request went out
    assert wire.seen and wire.seen[0]["response_format"]["json_schema"]["schema"]


async def test_model_list_drops_the_provider_prefix(wire: Wire) -> None:
    assert await model_routes.available_ids() == {"claude-opus-5-6", "claude-haiku-5-5"}
