import random

import pytest
from fastapi.testclient import TestClient

from lumi import db
from lumi.ai import models
from lumi.features import models as model_routes

from .fakes import Script
from .test_m4_chat_jobs import ask, events


def test_default_changes_only_after_a_working_test_call(api: TestClient, model: Script) -> None:
    model.steps = [TimeoutError(), "ok"]
    r = api.post("/api/models/default", json={"model": "claude-haiku-5-5"}).json()
    assert not r["ok"] and r["default"] == "claude-opus-5-6"
    assert [c["ok"] for c in r["checks"]] == [True, False, True] and "20 s" in r["checks"][1]["detail"]
    assert api.get("/api/models").json()["items"][2]["status"] == "unavailable"
    r = api.post("/api/models/default", json={"model": "claude-haiku-5-5"}).json()
    assert r["ok"] and models.order() == ["claude-haiku-5-5", "claude-opus-5-6", "claude-sonnet-5-6"]
    assert not api.post("/api/models/default", json={"model": "gpt"}).json()["ok"]


def test_order_and_refresh(api: TestClient, model: Script, monkeypatch: pytest.MonkeyPatch) -> None:
    assert api.put("/api/models/order", json={"models": ["claude-sonnet-5-6"]}).status_code == 422
    r = api.put("/api/models/order", json={"models": ["claude-opus-5-6", "claude-fable-5-2"]}).json()
    assert [m["id"] for m in r["items"] if m["place"] is not None] == ["claude-opus-5-6", "claude-fable-5-2"]

    async def ids() -> set[str]:
        return {"claude-opus-5-6"}

    monkeypatch.setattr(model_routes, "available_ids", ids)
    items = {m["id"]: m["status"] for m in api.post("/api/models/refresh").json()["items"]}
    assert items["claude-opus-5-6"] == "available" and items["claude-sonnet-5-6"] == "unavailable"


def test_costs_add_up_exactly_everywhere(api: TestClient, model: Script) -> None:
    rng = random.Random(1)
    for _ in range(300):
        usage = {
            "input_tokens": rng.randint(1, 250_000),
            "output_tokens": rng.randint(1, 9000),
            "input_token_details": {"cache_read": rng.randint(0, 1)},
        }
        name = rng.choice(list(models.BY_ID))
        db.insert("calls", id=db.new_id("k"), at="2026-01-01T00:00:00.000Z" if rng.random() < 0.1 else db.scalar("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')"),
                  purpose="x", assistant=rng.choice("abc"), message_id="", run_id="", workflow_id="", model=name, status="ok", error="",
                  input_tokens=usage["input_tokens"], output_tokens=usage["output_tokens"], cost_nano=models.cost(name, usage), ms=1)  # fmt: skip
    model.steps = [TimeoutError(), "Hi"]
    reply = ask(api, "Hello")
    events(api, reply["id"])
    u = api.get("/api/usage", params={"days": 7}).json()
    for parts in (u["days"], u["by_assistant"], u["by_model"]):
        assert sum(p["cost_nano"] for p in parts) == u["total_nano"]
    m = api.get("/api/usage/messages").json()["items"][0]
    assert sum(t["cost_nano"] for t in m["tries"]) == m["cost_nano"] and [
        t["status"] for t in m["tries"]
    ] == ["failed", "ok"]


def test_prices() -> None:
    million = {"input_tokens": 1_000_000, "output_tokens": 1_000_000}
    assert models.cost("claude-opus-5-6", million) == 24_000_000_000
    # Haiku costs more for prompts above 100K tokens.
    assert models.cost("claude-haiku-5-5", {"input_tokens": 100_000, "output_tokens": 0}) == 10_000_000
    assert models.cost("claude-haiku-5-5", {"input_tokens": 100_001, "output_tokens": 0}) == 50_000_500
    assert (
        models.cost(
            "claude-opus-5-6",
            {"input_tokens": 1000, "output_tokens": 0, "input_token_details": {"cache_read": 900}},
        )
        == 100 * 4000 + 900 * 200
    )
