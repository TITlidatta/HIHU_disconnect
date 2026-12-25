import asyncio
import os
import time
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from lumi import clock, db
from lumi.features import jobs, runs, workflows
from lumi.flows import engine
from lumi.flows.graph import Graph, as_text, items_of

from .fakes import Script
from .test_m4_chat_jobs import run_due
from .test_m8_safety import answer_next, open_tasks


def g(*steps: dict[str, Any], links: str) -> dict[str, Any]:
    """links: "s1>s2 s2:yes>s3"."""
    out = []
    for k in links.split():
        a, b = k.split(">")
        source, _, port = a.partition(":")
        out.append({"source": source, "target": b, "port": port or "next"})
    return {"steps": [{"id": "s1", "type": "trigger"}, *steps], "links": out}


def step(n: int, type_: str, **more: Any) -> dict[str, Any]:
    return {"id": f"s{n}", "type": type_, **more}


def add(n: int, title: str) -> dict[str, Any]:
    return step(n, "action", tool="create_task", args={"title": title})


def make(api: TestClient, graph: dict[str, Any], name: str = "Weekly recap") -> dict[str, Any]:
    r = api.post("/api/workflows", json={"name": name, "graph": graph})
    assert r.status_code == 201, r.text
    assert r.json()["issues"] == [], r.json()["issues"]
    return r.json()


def go(api: TestClient, w: dict[str, Any]) -> dict[str, Any]:
    r = api.post(f"/api/workflows/{w['id']}/run", json={"anyway": True})
    assert r.status_code == 201, r.text
    run_due(api)
    return api.get(f"/api/runs/{r.json()['run']}").json()


def issues(api: TestClient, graph: dict[str, Any], own: str = "") -> dict[str, str]:
    return {
        i["step"]: i["text"]
        for i in api.post("/api/workflows/check", json={"graph": graph, "workflow_id": own}).json()["issues"]
    }


def titles(api: TestClient) -> set[str]:
    return {t["title"] for t in api.get("/api/tasks").json()["items"]}


@pytest.fixture(autouse=True)
def quiet(api: TestClient) -> None:
    db.run("DELETE FROM jobs")


# ---- checking ----
def test_problems_point_at_the_step(api: TestClient) -> None:
    found = issues(api, g(
        step(2, "loop"), step(3, "assistant", assistant="personal", prompt="About {{person}} and {{nothing}}"), step(4, "condition", var="late"),
        step(5, "variable", var="Bad Name", value="x"), step(6, "action", tool="create_task"), links="s1>s2 s2:each>s3 s2>s4 s4:yes>s5",
    ))  # fmt: skip
    assert (
        "no list" in found["s2"]
        and "nothing" in found["s3"]
        and "“late”" in found["s4"]
        and "small letters" in found["s5"]
    )
    assert "title" in found["s6"]
    assert "circle" in issues(api, g(add(2, "a"), add(3, "b"), links="s1>s2 s2>s3 s3>s2"))["s2"]
    assert (
        "also comes after"
        in issues(
            api,
            g(
                step(2, "variable", var="l", value="a"),
                step(3, "loop", items="l"),
                add(4, "x"),
                links="s1>s2 s2>s3 s3:each>s4 s3>s4",
            ),
        )["s3"]
    )
    w = make(api, g(add(2, "a"), links="s1>s2"))
    assert "never end" in issues(api, g(step(2, "subflow", workflow=w["id"]), links="s1>s2"), w["id"])["s2"]


# ---- running ----
def test_condition_loop_variables_and_subworkflow(api: TestClient) -> None:
    sub = make(api, g(step(2, "variable", var="result", value="Hello {{today}}"), links="s1>s2"), "Greet")
    w = make(api, g(
        step(2, "variable", var="team", value="Rohan, Neha"), step(3, "condition", var="team", op="contains", value="neha"),
        step(4, "loop", items="team", item="person"), add(5, "Ask {{person}}"), add(6, "Never"), step(7, "subflow", workflow=sub["id"], save="greeting"),
        add(8, "{{greeting}}"), links="s1>s2 s2>s3 s3:yes>s4 s3:no>s6 s4:each>s5 s4>s7 s7>s8",
    ))  # fmt: skip
    r = go(api, w)
    assert r["status"] == "done", r
    have = titles(api)
    assert (
        {"Ask Rohan", "Ask Neha"} <= have
        and "Never" not in have
        and any(t.startswith("Hello ") for t in have)
    )
    state = {s["key"]: s["status"] for s in r["steps"]}
    assert state["s6"] == "skipped" and state["s5.1"] == state["s5.2"] == state["s7/s2"] == "done"
    assert (
        next(s for s in r["steps"] if s["key"] == "s5.2")["layer"]
        > next(s for s in r["steps"] if s["key"] == "s4")["layer"]
    )


def test_steps_side_by_side_really_overlap(api: TestClient, model: Script) -> None:
    model.delay = 0.05
    model.answer = lambda *_: "word " * 6
    w = make(
        api,
        g(
            *(step(n, "assistant", assistant="general", prompt="x", save=f"r{n}") for n in (2, 3, 4)),
            links="s1>s2 s1>s3 s1>s4",
        ),
    )
    began = time.perf_counter()
    r = go(api, w)
    took = time.perf_counter() - began
    assert r["status"] == "done" and sum(s["ms"] for s in r["steps"]) / 1000 > took * 1.5


def test_later_failure_takes_earlier_steps_back(api: TestClient, model: Script) -> None:
    before = titles(api)
    note = api.post("/api/notes", json={"title": "Keep", "body": "old"}).json()
    model.steps = [[("create_task", {"title": "From the assistant"})], "Added."]
    w = make(api, g(add(2, "One"), step(3, "assistant", assistant="personal", prompt="Add one"),
                    step(4, "action", tool="change_note", args={"note_id": note["id"], "body": "new"}),
                    step(5, "action", tool="read_note", args={"note_id": "missing"}), links="s1>s2 s2>s3 s3>s4 s4>s5"))  # fmt: skip
    r = go(api, w)
    assert r["status"] == "undone" and titles(api) == before
    assert api.get(f"/api/notes/{note['id']}").json()["body"] == "old"
    [h] = api.get(f"/api/workflows/{w['id']}/runs").json()["items"]
    assert "Step 5" in h["note"] and "steps 2, 3, 4 undone" in h["note"]
    assert {s["key"]: s["status"] for s in r["steps"]} == {
        "s1": "done",
        "s2": "undone",
        "s3": "undone",
        "s4": "undone",
        "s5": "failed",
    }
    assert db.scalar("SELECT COUNT(*) FROM audit WHERE decision='Undone'") == 3


@pytest.mark.parametrize(("approve", "otherwise"), [(True, "skip"), (False, "skip"), (False, "stop")])
def test_approval_step(api: TestClient, approve: bool, otherwise: str) -> None:
    w = make(
        api,
        g(
            add(2, "Before"),
            step(3, "approval", text="Send the recap?", otherwise=otherwise),
            add(4, "After"),
            links="s1>s2 s2>s3 s3>s4",
        ),
    )
    run_id = api.post(f"/api/workflows/{w['id']}/run", json={"anyway": True}).json()["run"]
    task = api.portal.start_task_soon(jobs.run_all_due)  # type: ignore[union-attr]
    asked = answer_next(api, approve)
    assert asked["title"] == "Send the recap?" and asked["who"] == "Weekly recap"
    task.result(10)
    r = api.get(f"/api/runs/{run_id}").json()
    assert r["status"] == ("done" if otherwise == "skip" else "undone")
    assert ("After" in titles(api)) == approve and ("Before" in titles(api)) == (otherwise == "skip")


def test_waiting_for_the_user_does_not_block_the_queue(api: TestClient) -> None:
    w = make(api, g(step(2, "approval", text="Ok?"), links="s1>s2"))
    api.put("/api/settings", json={"values": {"max_parallel_jobs": "1"}})
    api.post(f"/api/workflows/{w['id']}/run", json={"anyway": True})

    async def scene() -> int:
        jobs.start_due()
        while not db.scalar("SELECT COUNT(*) FROM approvals WHERE status='waiting'"):
            await asyncio.sleep(0.02)
        api_other = workflows.start(
            "", "Other", Graph.model_validate(g(add(2, "Other"), links="s1>s2")), "test"
        )
        jobs.start_due()
        while db.scalar("SELECT status FROM runs WHERE id=?", api_other) != "done":
            await asyncio.sleep(0.02)
        await jobs.shutdown()
        return api_other

    assert api.portal.call(scene) and "Other" in titles(api)  # type: ignore[union-attr]


def test_run_goes_on_after_a_restart_without_doing_things_twice(api: TestClient) -> None:
    w = make(
        api,
        g(
            add(2, "First"),
            step(3, "variable", var="x", value="kept"),
            add(4, "Second {{x}}"),
            links="s1>s2 s2>s3 s3>s4",
        ),
    )
    run_id = workflows.start(w["id"], "Weekly recap", Graph.model_validate(w["graph"]), "test")
    real = engine.Scope._do

    async def cut(self: Any, s: Any, key: str) -> Any:
        out = await real(self, s, key)
        if s.id == "s4":
            raise asyncio.CancelledError  # the computer goes off after the task was added, before it was noted
        return out

    engine.Scope._do = cut  # type: ignore[method-assign]
    try:
        with pytest.raises(BaseException):  # noqa: B017
            api.portal.call(engine.execute, run_id)  # type: ignore[union-attr]
    finally:
        engine.Scope._do = real  # type: ignore[method-assign]
    runs.recover()
    run_due(api)
    items = [t["title"] for t in api.get("/api/tasks").json()["items"]]
    assert items.count("First") == 1 and items.count("Second kept") == 1


def test_simulation_changes_nothing_and_comes_first(api: TestClient, model: Script) -> None:
    before = open_tasks(api)
    w = make(
        api,
        g(
            add(2, "One"),
            step(3, "approval", text="Send?"),
            step(4, "action", tool="send_email", args={"to": "a@b.example", "subject": "Hi", "body": "x"}),
            links="s1>s2 s2>s3 s3>s4",
        ),
    )
    refused = api.post(f"/api/workflows/{w['id']}/run", json={})
    assert refused.status_code == 409 and refused.json()["error"]["code"] == "not_simulated"
    run_id = api.post(
        "/api/workflows/simulate",
        json={"graph": w["graph"], "workflow_id": w["id"], "name": "Weekly recap", "version": 1},
    ).json()["run"]
    run_due(api)
    r = api.get(f"/api/runs/{run_id}").json()
    assert r["status"] == "done" and [s["text"] for s in r["steps"]][1:] == [
        "Would do: Create task “One”",
        "Would ask you: Send?",
        "Would do: Send “Hi” to 1 person",
    ]
    assert open_tasks(api) == before and api.get("/api/approvals").json()["planned"] == []
    assert api.get(f"/api/workflows/{w['id']}").json()["simulated"]
    assert api.post(f"/api/workflows/{w['id']}/run", json={}).status_code == 201


# ---- versions ----
def test_versions_compare_and_restore(api: TestClient) -> None:
    def at(day: str) -> dict[str, Any]:
        t = {
            "id": "t1",
            "kind": "schedule",
            "start_local": "2026-03-06T16:00",
            "tz": "Asia/Kolkata",
            "repeat": {"freq": "weekly", "days": [day]},
        }
        graph = g(add(2, "Recap"), links="s1>s2")
        graph["steps"][0]["triggers"] = [t]
        return graph

    w = make(api, at("friday"))
    body = {"name": "Weekly recap", "graph": at("thursday"), "version": 1, "note": "Moved to Thursday"}
    assert api.put(f"/api/workflows/{w['id']}", json=body).json()["version"] == 2
    assert api.put(f"/api/workflows/{w['id']}", json=body).status_code == 409
    new, old = api.get(f"/api/workflows/{w['id']}/versions").json()["items"]
    assert (
        "Every Thursday 16:00" in new["text"]
        and "Every Friday 16:00" in old["text"]
        and new["note"] == "Moved to Thursday"
    )
    back = api.post(f"/api/workflows/{w['id']}/restore/1").json()
    assert back["version"] == 3 and back["starts"] == ["Every Friday 16:00"]
    off = api.put(f"/api/workflows/{w['id']}/triggers/t1", json={"on": False}).json()
    assert off["version"] == 4 and off["starts"] == []


# ---- triggers ----
def on(
    api: TestClient, trigger: dict[str, Any], *steps: dict[str, Any], links: str = "s1>s2", name: str = "T"
) -> dict[str, Any]:
    graph = g(*steps, links=links)
    graph["steps"][0]["triggers"] = [{"id": "t1", **trigger}]
    w = make(api, graph, name)
    assert api.put(f"/api/workflows/{w['id']}/enabled", json={"on": True}).json()["enabled"]
    return w


def test_schedule_runs_once_after_a_long_sleep(api: TestClient) -> None:
    day = f"{clock.now() - timedelta(days=30):%Y-%m-%d}"
    w = on(
        api,
        {"kind": "schedule", "start_local": f"{day}T09:00", "tz": "UTC", "repeat": {"freq": "daily"}},
        add(2, "Daily"),
    )
    assert workflows.tick() == 0
    clock.travel(timedelta(days=5))
    assert workflows.tick() == 1 and workflows.tick() == 0
    [r] = api.get(f"/api/workflows/{w['id']}/runs").json()["items"]
    assert "late" in r["trigger"]


def test_file_mail_event_and_chain(api: TestClient, tmp_path: Path) -> None:
    folder = tmp_path / "Watch"
    folder.mkdir()
    (folder / "old.txt").write_text("x", "utf-8")
    api.post("/api/folders", json={"path": str(folder), "mode": "rw"})
    first = on(
        api,
        {"kind": "file", "folder": str(folder), "pattern": "*.txt"},
        step(2, "variable", var="result", value="Got {{file}}"),
        name="Files",
    )
    on(api, {"kind": "workflow", "workflow": first["id"]}, add(2, "Chain: {{result}}"), name="Chained")
    on(api, {"kind": "inbox", "title": "budget"}, add(2, "Mail {{mail_subject}}"), name="Mails")
    now = clock.now()
    api.post(
        "/api/events",
        json={
            "title": "Alpha steering",
            "start_local": f"{now:%Y-%m-%dT%H:%M}",
            "end_local": f"{now + timedelta(minutes=30):%Y-%m-%dT%H:%M}",
            "tz": "UTC",
        },
    )
    on(
        api,
        {"kind": "event", "title": "alpha steering", "when": "ends"},
        add(2, "After {{event_title}}"),
        name="Events",
    )
    assert workflows.tick() == 0  # what was there before is not news
    (folder / "new.txt").write_text("y", "utf-8")
    (folder / "new.log").write_text("y", "utf-8")
    (folder / "m.eml").write_bytes(
        b"From: Ann <ann@x.example>\nSubject: The budget\nDate: Tue, 3 Mar 2026 10:00:00 +0000\n\nHello"
    )
    assert workflows.tick() == 1  # the mail. The file could still be growing.
    os.utime(folder / "new.txt", (time.time() - 60, time.time() - 60))
    clock.travel(timedelta(minutes=45))
    assert workflows.tick() == 2 and workflows.tick() == 0
    task = api.portal.start_task_soon(jobs.run_all_due)  # type: ignore[union-attr]
    asked = answer_next(api, True)  # a stranger wrote the subject, so Lumi asks before it uses it
    assert asked["title"] == "Create task “Mail The budget”"
    task.result(20)
    have = titles(api)
    assert {"Mail The budget", "After Alpha steering"} <= have and any(
        t.startswith("Chain: Got ") and "new.txt" in t for t in have
    )


def test_workflow_that_starts_itself_is_switched_off(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(workflows, "MOST_PER_HOUR", 3)
    day = f"{clock.now() - timedelta(days=1):%Y-%m-%d}"
    w = on(
        api,
        {"kind": "schedule", "start_local": f"{day}T09:00", "tz": "UTC", "repeat": {"freq": "daily"}},
        add(2, "x"),
    )
    row = db.one("SELECT * FROM workflows WHERE id=?", w["id"])
    assert [workflows._fire(row, "x", {}, []) for _ in range(4)] == [1, 1, 1, 0]
    assert not api.get(f"/api/workflows/{w['id']}").json()["enabled"]


def test_lists_and_words(api: TestClient) -> None:
    assert (
        items_of("- Rohan\n2. Neha\n\n* Meera") == ["Rohan", "Neha", "Meera"]
        and items_of("a, b,c") == ["a", "b", "c"]
        and items_of("") == []
    )
    text = as_text(Graph.model_validate(g(step(2, "approval", text="Send?", minutes=10), links="s1>s2")))
    assert (
        text
        == "trigger\n  Only when you start it\n  then → step 2\nstep 2 · approval\n  Send? · 10 min, then skip"
    )
