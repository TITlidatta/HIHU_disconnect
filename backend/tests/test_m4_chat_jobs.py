import json
import time
import zipfile
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from lumi import clock, config, db
from lumi.ai import gateway, pii
from lumi.features import chat, jobs, reminders

from .fakes import Script


def events(api: TestClient, reply: str, after: int = 0) -> list[dict[str, Any]]:
    with api.stream("GET", f"/api/replies/{reply}/stream", params={"after": after}) as r:
        return [json.loads(line[6:]) for line in r.iter_lines() if line.startswith("data: ")]


def ask(api: TestClient, text: str, assistant: str = "personal", chat_id: str = "") -> dict[str, Any]:
    chat_id = chat_id or api.post("/api/chats", json={"assistant": assistant}).json()["id"]
    r = api.post(f"/api/chats/{chat_id}/messages", json={"text": text})
    assert r.status_code == 201, r.text
    return r.json()["reply"]


def test_reply_streams_uses_tools_and_counts_cost(api: TestClient, model: Script) -> None:
    model.steps = [[("create_task", {"title": "Call Rohan", "due": "2026-12-30T17:00"})], "I added the task."]
    reply = ask(api, "Remind me to call Rohan")
    got = events(api, reply["id"])
    end = got[-1]["message"]
    assert [e["seq"] for e in got] == list(range(1, len(got) + 1))
    assert end["status"] == "finished" and end["text"] == "I added the task."
    assert [c["status"] for c in end["cards"]] == ["done"] and end["cards"][0]["link"].startswith("/tasks/")
    assert api.get("/api/tasks").json()["items"][0]["title"] == "Call Rohan"
    # Two calls of 100 in and 20 out on Opus: 2 x (100 x 4000 + 20 x 20000) nano-dollars.
    assert end["cost_nano"] == 1_600_000 and api.get("/api/status").json()["cost_today_nano"] == 1_600_000
    # A client that lost the connection gets only what it has not seen.
    assert events(api, reply["id"], after=len(got) - 1) == got[-1:]
    assert db.scalar("SELECT decision FROM audit WHERE who='Personal assistant'") == "Allowed"


def test_stop_really_stops_and_continue_does_not_repeat(api: TestClient, model: Script) -> None:
    model.delay, model.steps = 0.05, ["one two three four five six seven eight nine ten " * 20]
    reply = ask(api, "Count")
    time.sleep(0.4)
    assert api.post(f"/api/chats/{reply['chat_id']}/messages", json={"text": "x"}).status_code == 409
    stopped = api.post(f"/api/replies/{reply['id']}/stop").json()
    assert stopped["status"] == "stopped" and 0 < len(stopped["text"]) < 400
    time.sleep(0.2)
    assert api.get(f"/api/replies/{reply['id']}").json()["text"] == stopped["text"]
    assert db.one("SELECT status, estimated FROM calls") == {"status": "stopped", "estimated": 1}
    # The model repeats the last words; the reader must not see them twice.
    model.delay = 0
    model.steps = [stopped["text"][-20:].lstrip() + "and that is all."]
    api.post(f"/api/replies/{reply['id']}/continue")
    end = events(api, reply["id"])[-1]["message"]
    assert (
        end["text"] == stopped["text"] + "and that is all." and end["resumed"] and end["status"] == "finished"
    )


def test_a_broken_answer_is_dropped_and_a_failed_model_falls_back(api: TestClient, model: Script) -> None:
    model.steps = [("Half an", ConnectionError())]
    reply = ask(api, "Hi")
    end = events(api, reply["id"])[-1]["message"]
    assert end["status"] == "dropped" and end["text"].strip() == "Half an"
    model.steps = [TimeoutError(), "From the second model"]
    api.post(f"/api/replies/{reply['id']}/retry")
    end = events(api, reply["id"])[-1]["message"]
    assert (end["status"], end["text"], end["model"]) == (
        "finished",
        "From the second model",
        "claude-sonnet-5-6",
    )
    assert [t["status"] for t in api.get(f"/api/replies/{reply['id']}").json()["tries"]] == [
        "dropped",
        "failed",
        "ok",
    ]


def test_all_models_failing_is_explained(api: TestClient, model: Script) -> None:
    model.steps = [TimeoutError(), ConnectionError(), gateway.Refused("The model declined to answer")]
    end = events(api, ask(api, "Hi")["id"])[-1]["message"]
    assert end["status"] == "failed" and end["error"]["code"] == "all_models_failed"
    assert [t["model"] for t in end["error"]["tries"]] == [
        "claude-opus-5-6",
        "claude-sonnet-5-6",
        "claude-haiku-5-5",
    ]


def test_replies_cut_by_a_restart_are_never_finished(api: TestClient) -> None:
    c = api.post("/api/chats", json={}).json()
    db.insert(
        "messages",
        id="gx",
        chat_id=c["id"],
        role="assistant",
        text="Half",
        status="streaming",
        assistant="personal",
        at=clock.iso(),
    )
    chat.recover()
    assert events(api, "gx")[0]["message"]["status"] == "dropped"


def test_daily_limit_and_missing_key(api: TestClient, model: Script, cfg: config.Config) -> None:
    db.insert("calls", id="k", at=clock.iso(), purpose="chat", assistant="Personal assistant", message_id="", run_id="", workflow_id="", model="m", status="ok", error="", input_tokens=0, output_tokens=0, cost_nano=2_000_000_000, ms=1)  # fmt: skip
    assert events(api, ask(api, "Hi")["id"])[-1]["message"]["error"]["code"] == "daily_limit"
    cfg.env.pop("ANTHROPIC_API_KEY")
    assert events(api, ask(api, "Hi", "tasks")["id"])[-1]["message"]["error"]["code"] == "no_key"


def test_personal_details_never_reach_the_model(api: TestClient, model: Script) -> None:
    db.insert("people", id="p1", name="Rohan Mehta", email="rohan@helio.example")
    model.steps = [
        [("create_task", {"title": "Mail [PERSON_1] at [EMAIL_1]"})],
        "I will write to [PERSON_1] ([EMAIL_1]).",
    ]
    end = events(
        api, ask(api, "Mail Rohan Mehta at rohan@helio.example or +91 98765 43210 on 2026-03-04 15:00")["id"]
    )[-1]["message"]
    sent = " ".join(str(m.content) for call in model.seen for m in call)
    assert "Rohan" not in sent and "helio" not in sent and "98765" not in sent and "2026-03-04 15:00" in sent
    assert end["text"] == "I will write to Rohan Mehta (rohan@helio.example)."
    assert api.get("/api/tasks").json()["items"][0]["title"] == "Mail Rohan Mehta at rohan@helio.example"


def test_half_received_stand_ins_are_held_back(api: TestClient) -> None:
    m = pii.Masker("s")
    m.mask("a@b.example")
    u = pii.StreamUnmasker(m)
    assert [u.feed("Write to [EMA"), u.feed("IL_1"), u.feed("] now [x]")] == [
        "Write to ",
        "",
        "a@b.example now [x]",
    ]


def test_continue_removes_only_real_repeats() -> None:
    assert chat.without_repeat("the rollback reopens writes", "rollback reopens writes after") == " after"
    assert chat.without_repeat("I like the", "the sea") == "the sea"


# ---- jobs ----
@pytest.fixture
def work(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    log: list[str] = []

    async def fine(job: jobs.Job) -> str:
        log.append(job.title)
        return "ok"

    async def bad(job: jobs.Job) -> str:
        raise ValueError("The disk is full")

    monkeypatch.setitem(jobs.handlers, "fine", fine)
    monkeypatch.setitem(jobs.handlers, "bad", bad)
    db.run("DELETE FROM jobs")
    return log


def run_due(api: TestClient) -> None:
    api.portal.call(jobs.run_all_due)  # type: ignore[union-attr]


def test_jobs_run_by_priority_within_the_limit(api: TestClient, work: list[str]) -> None:
    for n, p in ((1, 0), (2, 1), (3, 2)):
        jobs.add("fine", f"J{n}", priority=p)
    run_due(api)
    assert work == ["J3", "J2", "J1"]
    assert api.get("/api/jobs").json()["finished_today"] == 3


def test_failing_job_waits_longer_each_time_then_goes_to_the_dead_list(
    api: TestClient, work: list[str]
) -> None:
    job = jobs.add("bad", "Import mail")
    waits = []
    for _ in range(4):
        run_due(api)
        row = api.get("/api/jobs").json()["items"][0]
        assert row["status"] == "failed" and row["error"] == "The disk is full"
        waits.append(row["wait_seconds"])
        clock.travel(clock._offset + timedelta(seconds=row["wait_seconds"] + 1))
    run_due(api)
    assert waits == [10, 20, 40, 80]
    assert api.get("/api/jobs", params={"status": "dead"}).json()["items"][0]["tries"] == 5
    assert api.post(f"/api/jobs/{job}/retry").json()["tries"] == 0


def test_pause_and_cancel(api: TestClient, work: list[str]) -> None:
    api.put("/api/jobs/pause", json={"paused": True})
    job = jobs.add("fine", "J")
    run_due(api)
    assert work == []
    assert api.post(f"/api/jobs/{job}/cancel").json()["status"] == "cancelled"
    api.put("/api/jobs/pause", json={"paused": False})
    run_due(api)
    assert work == [] and api.post(f"/api/jobs/{job}/cancel").status_code == 409


# ---- reminders ----
@pytest.mark.parametrize(
    ("missed", "shown", "words"),
    [("late", 3, "Delivered late"), ("merge", 1, "Missed 3 times"), ("drop", 0, "Dropped")],
)
def test_missed_reminders_follow_their_rule(api: TestClient, missed: str, shown: int, words: str) -> None:
    db.run("DELETE FROM jobs")
    start = (clock.now() + timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M")
    r = api.post(
        "/api/reminders",
        json={
            "title": "Backup",
            "start_local": start,
            "tz": "UTC",
            "repeat": {"freq": "daily"},
            "missed": missed,
        },
    ).json()
    clock.travel(timedelta(days=2, hours=1))
    run_due(api)
    assert len([n for n in api.get("/api/notifications").json()["items"] if n["title"] == "Backup"]) == shown
    after = next(x for x in api.get("/api/reminders").json()["items"] if x["id"] == r["id"])
    assert words in after["last_note"] and clock.parse(after["next_at"]) > clock.now()
    assert db.scalar("SELECT COUNT(*) FROM jobs WHERE kind='reminder' AND status='waiting'") == 1


def test_briefing_lists_the_day_and_plans_the_next(api: TestClient) -> None:
    api.post("/api/tasks", json={"title": "Budget", "due_at": clock.iso()})
    api.post("/api/briefing/run")
    run_due(api)
    b = api.get("/api/reminders").json()["briefing"]
    assert [t["title"] for t in b["last"]["body"]["due"] + b["last"]["body"]["late"]] == ["Budget"]
    assert db.scalar("SELECT COUNT(*) FROM jobs WHERE kind='briefing' AND status='waiting'") == 1
    api.put("/api/briefing", json={"on": False})
    reminders.recover()
    assert db.scalar("SELECT COUNT(*) FROM jobs WHERE kind='briefing' AND status='waiting'") == 0


# ---- uploads ----
def upload(api: TestClient, name: str, body: bytes, piece: int = 1000) -> dict[str, Any]:
    u = api.post("/api/uploads", json={"name": name, "size": len(body)}).json()
    for at in range(0, len(body), piece) if u["status"] == "uploading" else ():
        r = api.put(f"/api/uploads/{u['id']}", params={"offset": at}, content=body[at : at + piece])
        assert r.status_code == 200, r.text
    run_due(api)
    return next(x for x in api.get("/api/uploads").json()["items"] if x["id"] == u["id"])


def test_upload_resumes_from_where_the_backend_is(api: TestClient) -> None:
    body = b"hello world " * 300
    u = api.post("/api/uploads", json={"name": "a.txt", "size": len(body)}).json()
    api.put(f"/api/uploads/{u['id']}", params={"offset": 0}, content=body[:1000])
    api.post(f"/api/uploads/{u['id']}/pause")
    r = api.put(f"/api/uploads/{u['id']}", params={"offset": 500}, content=b"x")
    assert r.status_code == 409 and r.json()["error"]["received"] == 1000
    api.put(f"/api/uploads/{u['id']}", params={"offset": 1000}, content=body[1000:])
    run_due(api)
    row = api.get("/api/uploads").json()["items"][0]
    assert row["status"] == "done" and Path(row["path"]).read_bytes() == body


def test_unsafe_files_are_refused_with_a_reason(api: TestClient, tmp_path: Path) -> None:
    assert upload(api, "setup.exe", b"MZ")["reason"] == "Blocked: not a document type"
    assert "program" in upload(api, "notes.txt", b"MZ\x90\x00")["reason"]
    assert "not a real pdf" in upload(api, "x.pdf", b"hello")["reason"]
    z = tmp_path / "x.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("ok/readme.md", "hi")
        f.writestr("../../evil.txt", "no")
        f.writestr("run.bat", "no")
    row = upload(api, "x.zip", z.read_bytes())
    assert row["status"] == "done" and row["reason"].startswith("2 files")
    assert [p.name for p in Path(row["path"]).rglob("*") if p.is_file()] == ["readme.md"]
