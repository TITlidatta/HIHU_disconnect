import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import BaseMessage

from lumi import db
from lumi.features import meetings, presentations

from .fakes import Script
from .test_m4_chat_jobs import ask, events, run_due

TALK = """Alpha weekly
[00:10] Meera: Do we cut over on Saturday?
[12:40] Rohan: I can own the switch, but not the rollback.
[31:05] Neha: Agreed, Saturday night. I tell Helio by Friday.
[52:10] Meera: Good."""


def kind_of(messages: list[BaseMessage]) -> str:
    head = str(messages[0].content)
    return next(
        (
            k
            for k, w in (
                ("decisions", "every decision"),
                ("actions", "every action"),
                ("trends", "main topics"),
                ("summary", "Write a summary"),
            )
            if w in head
        ),
        "",
    )


def talk(messages: list[BaseMessage], _: str) -> Any:
    return {
        "decisions": {"decisions": [{"text": "Cut over on Saturday night", "line": 3}, {"text": "Invented", "line": 99}]},
        "actions": {"actions": [{"title": "Tell Helio", "owner": "Neha", "due": "2026-03-06T17:00", "line": 3}, {"title": "Find a rollback owner", "owner": "", "due": "soonish", "line": 2}]},
        "trends": {"topics": [{"name": "Rollback owner", "decided": False, "line": 2}]},
    }.get(kind_of(messages), "They cut over on Saturday.")  # fmt: skip


@pytest.fixture
def meeting(api: TestClient, model: Script) -> dict[str, Any]:
    db.run("DELETE FROM jobs")
    model.answer = talk
    r = api.post(
        "/api/meetings", json={"title": "Alpha weekly", "text": TALK, "held_at": "2026-03-03T10:00:00Z"}
    )
    assert r.status_code == 201, r.text
    return r.json()


def read(api: TestClient, m: dict[str, Any]) -> dict[str, Any]:
    return api.get(f"/api/meetings/{m['id']}").json()


def test_meeting_becomes_summary_tasks_and_quotes(api: TestClient, meeting: dict[str, Any]) -> None:
    assert (
        meeting["status"] == "waiting"
        and meeting["minutes"] == 52
        and meeting["people"] == ["Meera", "Rohan", "Neha"]
    )
    run_due(api)
    m = read(api, meeting)
    assert m["status"] == "done" and m["summary"] == "They cut over on Saturday."
    assert [d["text"] for d in m["decisions"]] == ["Cut over on Saturday night"]  # no line, no proof
    assert {q["who"]: q["at"] for q in m["quotes"]} == {"Rohan": "12:40", "Neha": "31:05"}
    tasks = api.get("/api/tasks").json()["items"]
    assert {t["title"] for t in tasks} == {"Tell Helio", "Find a rollback owner"} and all(
        a["task_id"] for a in m["actions"]
    )
    run = api.get(f"/api/runs/{m['run_id']}").json()
    layers = {s["key"]: s["layer"] for s in run["steps"]}
    assert layers["decisions"] == layers["actions"] == layers["trends"] == 2 and layers["summary"] == 3
    assert run["cost_nano"] == db.scalar("SELECT SUM(cost_nano) FROM calls") > 0


def test_failed_step_keeps_the_others_and_resume_goes_on(
    api: TestClient, model: Script, meeting: dict[str, Any]
) -> None:
    model.answer = lambda m, n: TimeoutError() if kind_of(m) == "actions" else talk(m, n)
    run_due(api)
    m = read(api, meeting)
    run = api.get(f"/api/runs/{m['run_id']}").json()
    assert run["status"] == "partly"
    assert {s["key"]: s["status"] for s in run["steps"]} == {
        "read": "done", "split": "done", "decisions": "done", "actions": "failed", "trends": "done", "summary": "paused", "save": "paused",
    }  # fmt: skip
    assert "No answer within" in m["failed"][0]["error"]
    model.answer, before = talk, len(model.seen)
    api.post(f"/api/runs/{run['id']}/resume")
    run_due(api)
    assert read(api, meeting)["status"] == "done"
    assert [kind_of(s) for s in model.seen[before:]] == ["actions", "summary"]  # nothing is paid twice


def test_replay_branch_compare_and_keep(api: TestClient, model: Script, meeting: dict[str, Any]) -> None:
    run_due(api)
    first = read(api, meeting)["run_id"]

    def other(messages: list[BaseMessage], n: str) -> Any:
        if kind_of(messages) == "actions":
            assert "Rohan is the owner" in messages[0].content
            return {
                "actions": [
                    {"title": "Rohan writes the rollback plan", "owner": "Rohan", "due": "", "line": 2}
                ]
            }
        return talk(messages, n)

    model.answer, before = other, len(model.seen)
    b = api.post(
        f"/api/runs/{first}/branch", json={"step": "actions", "instructions": "Rohan is the owner"}
    ).json()
    run_due(api)
    assert [kind_of(s) for s in model.seen[before:]] == ["actions", "summary"]
    c = api.get(f"/api/runs/{first}/compare/{b['id']}").json()
    assert {s["key"]: s["result"] for s in c["steps"]}["actions"] == "changed"
    assert {s["key"]: s["result"] for s in c["steps"]}["decisions"] == "same"
    assert (
        api.get("/api/tasks").json()["total"] == 2 and read(api, meeting)["run_id"] == first
    )  # a copy changes nothing
    api.post(f"/api/runs/{b['id']}/keep")
    assert read(api, meeting)["run_id"] == b["id"] and api.get("/api/tasks").json()["total"] == 3
    r = api.post(f"/api/runs/{first}/replay").json()
    assert r["relation"] == "replay" and len(r["family"]) == 3
    run_due(api)
    assert api.get("/api/tasks").json()["total"] == 3


def test_trend_over_meetings(api: TestClient, meeting: dict[str, Any]) -> None:
    api.post("/api/meetings", json={"title": "Second", "text": TALK, "held_at": "2026-03-10T10:00:00Z"})
    run_due(api)
    t = api.get("/api/meetings").json()["trend"]
    assert (t["topic"], t["times"], t["of"]) == ("Rollback owner", 2, 2)
    assert api.post("/api/meetings", json={"text": "no speakers here"}).status_code == 422


def test_chat_replies_are_runs(api: TestClient, model: Script) -> None:
    model.steps = [[("create_task", {"title": "Call"})], "Done."]
    events(api, ask(api, "Add it")["id"])
    [r] = api.get("/api/runs", params={"kind": "chat"}).json()["items"]
    assert r["status"] == "done" and r["steps_total"] == 2 and not r["can_replay"]
    assert api.post(f"/api/runs/{r['id']}/replay").status_code == 409


# ---- presentations and mail ----
def test_presentation_cannot_carry_code(api: TestClient, model: Script) -> None:
    bad = "<script>alert(1)</script><img src=x onerror=alert(1)>"
    deck = {
        "title": bad,
        "kicker": bad,
        "slides": [
            {"title": bad, "bullets": [bad], "notes": bad},
            {"title": "Two", "bullets": [], "notes": ""},
        ],
    }
    model.steps = [deck, {**deck, "title": "Changed"}]
    p = api.post("/api/presentations", json={"topic": "Alpha steering"}).json()
    page = api.get(f"/api/presentations/{p['id']}/page").text
    assert (
        "<script" not in page
        and "<img" not in page
        and page.count("<section>") == 2
        and "default-src 'none'" in page
    )
    assert api.get(f"/api/presentations/{p['id']}/page?slide=2").text.count("<section>") == 1
    assert (
        api.post(f"/api/presentations/{p['id']}/change", json={"wish": "Shorter"}).json()["title"]
        == "Changed"
    )
    assert api.post(f"/api/presentations/{p['id']}/undo").json()["title"] == bad
    assert presentations.TEMPLATES.keys() == {"clean", "dark", "bold"}


def test_email_drafts_are_never_sent(api: TestClient, model: Script, tmp_path: Path) -> None:
    box = tmp_path / "Inbox"
    box.mkdir()
    (box / "a.eml").write_bytes(
        b"From: Priya <p@helio.example>\nSubject: Slots\nDate: Tue, 03 Mar 2026 09:00:00 +0000\n\nCan we meet at 16:00?"
    )
    api.post("/api/folders", json={"path": str(box)})
    [m] = api.get("/api/emails").json()["items"]
    assert (m["name"], m["subject"], m["status"]) == ("Priya", "Slots", "needs_reply")
    model.steps = ["Hi Priya, yes.", "Hi Priya, no."]
    d = api.post(f"/api/emails/{m['id']}/draft", json={"wish": "say yes"}).json()["draft"]
    assert (d["subject"], d["body"], d["recipient"]) == ("Re: Slots", "Hi Priya, yes.", "p@helio.example")
    assert "p@helio.example" not in json.dumps([x.content for x in model.seen[0]])
    edit = {"subject": d["subject"], "body": "Mine", "version": 1}
    assert api.put(f"/api/drafts/{d['id']}", json=edit).json()["version"] == 2
    assert api.put(f"/api/drafts/{d['id']}", json=edit).status_code == 409
    assert api.post(f"/api/emails/{m['id']}/draft", json={}).json()["draft"]["body"] == "Hi Priya, no."


# ---- memory ----
def add(api: TestClient, text: str) -> dict[str, Any]:
    return api.post("/api/memory", json={"text": text}).json()


def test_memory_learns_uses_and_explains(api: TestClient, model: Script) -> None:
    model.steps = [
        [("remember", {"text": "Prefers meetings after 11:00", "quote": "nothing before 11 please"})],
        "Noted.",
    ]
    reply = ask(api, "Plan my week, nothing before 11 please")
    events(api, reply["id"])
    [m] = api.get("/api/memory").json()["items"]
    assert (
        m["quote"] == "nothing before 11 please"
        and m["link"] == f"/chat/{reply['chat_id']}"
        and m["uses"] == 0
    )
    model.steps = ["Sure."]
    events(api, ask(api, "Find time for meetings after lunch", "calendar")["id"])
    assert "Prefers meetings after 11:00" in str(model.seen[-1][0].content)
    [m] = api.get("/api/memory").json()["items"]
    assert m["used_by"] == {"Calendar assistant": 1}
    api.delete(f"/api/memory/{m['id']}")
    model.steps = ["Sure."]
    events(api, ask(api, "Find time for meetings after lunch")["id"])
    assert "after 11:00" not in str(model.seen[-1][0].content)


def test_memory_merges_and_lets_the_user_settle_conflicts(api: TestClient, model: Script) -> None:
    add(api, "Prefers short answers in chat")
    assert add(api, "prefers short answers in chat")["result"] == "merged"
    model.steps = [{"relation": "conflict", "merged": ""}]
    new = add(api, "Prefers long answers in chat")
    assert new["result"] == "conflict" and new["conflict"]["text"] == "Prefers short answers in chat"
    model.steps = ["Hi."]
    events(api, ask(api, "Prefers answers in chat")["id"])
    assert "answers in chat" not in str(model.seen[-1][0].content)  # not used while unsettled
    api.post(f"/api/memory/{new['id']}/choose", json={"keep": new["id"]})
    states = {m["text"]: (m["status"], m["reason"]) for m in api.get("/api/memory").json()["items"]}
    assert states["Prefers long answers in chat"][0] == "active"
    assert states["Prefers short answers in chat"] == ("dropped", "you chose the other one")


def test_memory_clean_up_and_secrets(api: TestClient, model: Script) -> None:
    db.run("DELETE FROM memories")
    a, _ = add(api, "Works from Zurich on Mondays"), add(api, "Likes tea")
    db.run(
        "INSERT INTO memories SELECT 'old', 'Phone ends with 42', status, reason, 'mail', '', '', '', merged, '', '{}', NULL, NULL, 1, '2020-01-01T00:00:00.000Z', updated_at FROM memories WHERE id=?",
        a["id"],
    )
    model.steps = [{"relation": "different", "merged": ""}]
    add(api, "Works from Zurich on Mondays and Tuesdays")
    model.steps = [{"relation": "same", "merged": "Works from Zurich on Mondays and Tuesdays"}]
    assert api.post("/api/memory/clean").json() == {"merged": 1, "conflicts": 0, "dropped": 1}
    assert api.post("/api/memory", json={"text": "Card 4111 1111 1111 1111"}).status_code == 400


def test_transcript_lines() -> None:
    got = meetings.lines_of("Title\n[1:02:03] Ann Lee: hi\nstill Ann\nBob (00:10): yes: really\nhttps://x.y")
    assert (
        got[0] == {"who": "Ann Lee", "at": "1:02:03", "text": "hi still Ann"}
        and got[1]["who"] == "Bob"
        and got[1]["text"].startswith("yes: really")
    )
