from __future__ import annotations

import json
import sqlite3
import time
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from lumi import clock, config, db
from lumi.app import create_app
from lumi.features import audit, health, jobs, quality, report

from .conftest import TOKEN
from .fakes import Script


def spend(days_ago: int, dollars: float) -> None:
    db.insert(
        "calls", id=db.new_id("k"), at=clock.iso(clock.now() - timedelta(days=days_ago)), purpose="chat", assistant="A", message_id="", run_id="",
        workflow_id="", model="claude-opus-5-6", status="ok", error="", input_tokens=1, output_tokens=1, cost_nano=round(dollars * 1e9), ms=1,
    )  # fmt: skip


def midday() -> None:
    """The 10th of a month at noon, so the month has a past and a future."""
    clock.travel(timedelta())
    now = clock.now()
    clock.travel(now.replace(year=2026, month=3, day=10, hour=6, minute=30) - now)


def test_a_forecast_needs_enough_days_and_says_so(api: TestClient) -> None:
    midday()
    assert api.get("/api/usage/report").json()["enough"] is False
    for d in range(4, -1, -1):
        spend(d, 1)
    # Five days with cost, but the first and the last one are not full days.
    got = api.get("/api/usage/report").json()
    assert (got["known_days"], got["enough"], got["so_far_nano"]) == (3, False, 5_000_000_000)
    assert "forecast" not in got and "outcomes" not in got


def test_the_forecast_is_a_range_that_fits_the_past(api: TestClient) -> None:
    midday()
    for d in range(28, -1, -1):
        spend(d, 1.0 if d % 2 else 2.0)
    got = api.get("/api/usage/report").json()
    # 10 days are over with about 1.50 a day, 21 more follow.
    m = got["month"]
    assert m["low"] < m["mid"] < m["high"]
    assert 42e9 < m["mid"] < 52e9
    assert got["outcomes"] == sorted(got["outcomes"]) and len(got["outcomes"]) == 101
    assert got["outcomes"][50] == pytest.approx(m["mid"], rel=0.01)
    assert [f["day"] for f in got["forecast"]][:1] == ["2026-03-10"] and len(got["forecast"]) == 22
    widths = [f["total"]["high"] - f["total"]["low"] for f in got["forecast"]]
    assert widths[0] < widths[7] < widths[-1]
    assert got["quarter"]["name"] == "April to June 2026" and got["quarter"]["days"] == 91
    assert 115e9 < got["quarter"]["mid"] < 158e9
    # The budget of 40 dollars is used up before the end of the month, and the day is named.
    assert got["over_day"] and "2026-03-20" < got["over_day"] <= "2026-03-31"
    assert api.get("/api/usage/report").json() == got  # the same question gives the same answer


def test_the_range_is_wider_with_less_data() -> None:
    first = date(2026, 3, 2)
    days = [first + timedelta(days=i) for i in range(30)]
    width = {}
    for n in (6, 24):
        history = [(first - timedelta(days=i + 1), 3_000_000_000 if i % 3 == 0 else 0) for i in range(n)]
        span = report._span(report.simulate(history, days, 1).sum(axis=1))
        width[n] = span["high"] - span["low"]
    assert width[6] > width[24] * 1.3


def test_the_last_quarter_rolls_into_the_next_year(api: TestClient) -> None:
    now = clock.now()
    clock.travel(now.replace(year=2026, month=11, day=30, hour=6) - now)
    for d in range(8):
        spend(d, 1)
    assert api.get("/api/usage/report").json()["quarter"]["name"] == "January to March 2027"


def test_run_lookup_shows_the_work_but_no_private_words(api: TestClient) -> None:
    run_id = db.insert("runs", kind="chat", title="SECRET plan", assistant="Calendar assistant", status="done", input={"x": "SECRET"}, started_at=clock.iso(), finished_at=clock.iso())  # fmt: skip
    for n, (key, label, icon) in enumerate(
        (
            ("c1", "Create event “SECRET dinner”", "calendar-plus"),
            ("answer", "Write the answer", "message-square"),
        )
    ):
        db.insert(
            "run_steps",
            run_id=run_id,
            key=key,
            n=n,
            label=label,
            icon=icon,
            status="done",
            text="SECRET",
            ms=5,
        )
    got = api.get(f"/api/lookup/run-{run_id}")
    assert got.status_code == 200 and "SECRET" not in got.text
    assert [s["label"] for s in got.json()["steps"]] == ["Action", "Write the answer"]
    assert api.get(f"/api/lookup/%23{run_id}").json()["assistant"] == "Calendar assistant"
    assert api.get("/api/lookup/hello").status_code == 422
    assert api.get("/api/lookup/run-999999").status_code == 404


def test_a_gap_is_only_real_when_it_is_bigger_than_the_noise() -> None:
    noisy = quality.judge_gap([0.9, 0.6, 0.8, 1.0, 0.7], [0.8, 0.9, 0.7, 1.0, 0.9])
    assert noisy["verdict"] == "noise" and noisy["needed"] > 5
    assert quality.judge_gap([0.5] * 10, [0.9] * 10)["verdict"] == "better"
    assert quality.judge_gap([0.9, 0.8] * 5, [0.5, 0.4] * 5)["verdict"] == "worse"
    assert quality.judge_gap([0.5], [0.9]) == {"gap": 0.4, "half": None, "verdict": "few", "needed": None}
    # Two equal pairs do not prove anything.
    assert quality.judge_gap([0.8, 0.8], [0.9, 0.9])["verdict"] == "noise"


def answers(messages: list, model: str) -> object:
    head = str(messages[0].content)
    if head.startswith("You mark the answer"):
        text = messages[-1].content
        return {"why": "Fine", "mark": 9 if "SHORT" in text else 5}
    if "Answer SHORT" in head:
        return "SHORT answer"
    if messages[-1].type == "human" and "dentist" in str(messages[-1].content):
        return [("create_task", {"title": "Call the dentist"})]
    return "An answer"


def test_measuring_marks_every_kind_and_changes_nothing(api: TestClient, model: Script) -> None:
    model.answer = answers
    got = api.post("/api/quality/measure")
    assert got.status_code == 201 and got.json()["measuring"]
    assert api.post("/api/quality/measure").status_code == 409
    api.portal.call(jobs.run_all_due)  # type: ignore[union-attr]
    kinds = {k["kind"]: k for k in api.get("/api/quality").json()["kinds"]}
    assert kinds["tasks"]["score"] == 0.5 and kinds["tasks"]["n"] == 6
    assert 0 < kinds["tasks"]["low"] < 0.5 < kinds["tasks"]["high"] < 1
    assert kinds["documents"]["score"] is None and kinds["documents"]["cases"] == 0
    assert api.get("/api/tasks").json()["total"] == 0  # a dry run
    judged = [str(m[-1].content) for m in model.seen if str(m[0].content).startswith("You mark")]
    assert any("Would do: " in j for j in judged)


def test_two_prompts_are_compared_in_pairs_and_a_restart_pays_nothing_twice(
    api: TestClient, model: Script
) -> None:
    model.answer = answers
    body = {"assistant": "tasks", "proposed": "Answer SHORT", "requests": ["One", "Two"], "runs": 5}
    same = api.get("/api/assistants").json()["items"]
    now = next(a for a in same if a["id"] == "tasks")["instructions"]
    assert api.post("/api/quality/compare", json={**body, "proposed": now}).status_code == 422
    test = api.post("/api/quality/compare", json=body).json()["tests"][0]
    # A part is done already, as after a crash in the middle.
    db.insert("quality_scores", batch=test["id"], kind="compare", side="current", n=0, score=0.5, request="One", why="", at=clock.iso())  # fmt: skip
    api.portal.call(jobs.run_all_due)  # type: ignore[union-attr]
    t = api.get("/api/quality").json()["tests"][0]
    assert (t["status"], t["pairs"], t["verdict"]) == ("done", 5, "better")
    assert t["gap"] == pytest.approx(0.4) and t["sides"][1]["score"] == pytest.approx(0.9)
    assert sum(str(m[0].content).startswith("You mark") for m in model.seen) == 9
    assert api.delete(f"/api/quality/tests/{t['id']}").json()["tests"] == []


def test_crash_reports_are_off_and_hold_nothing_private(api: TestClient, cfg: config.Config) -> None:
    def boom(e: str) -> None:
        raise ValueError("SECRET words")

    folder = cfg.data_dir / "crash-reports"
    for on in (False, True):
        if on:
            assert api.put("/api/health/crash-reports", json={"on": True}).json()["crash_reports"] is True
        try:
            boom("x")
        except ValueError as e:
            health.on_crash(e, "/api/chats/c1f0a2SECRET/messages?q=SECRET")
        assert folder.exists() is on
    last = api.get("/api/health").json()["last_crash"]
    assert last["error"] == "ValueError" and last["screen"] == "/api/chats/…/messages"
    files = list(folder.glob("*.json"))
    assert (
        len(files) == 1 and "SECRET" not in files[0].read_text() and json.loads(files[0].read_text()) == last
    )
    assert set(last) == set(api.get("/api/health").json()["example"])
    assert (
        api.post("/api/health/crash", json={"error": "Type Error: SECRET", "screen": "/"}).status_code == 422
    )
    api.post("/api/health/crash", json={"error": "TypeError", "screen": "/notes/n12345"})
    assert api.get("/api/health").json()["last_crash"]["screen"] == "/notes/…"


def test_daily_copy_is_complete_and_only_a_week_is_kept(api: TestClient, cfg: config.Config) -> None:
    api.post("/api/tasks", json={"title": "Keep me"})
    for _ in range(9):
        health.back_up()
        clock.travel(clock.now() - clock.datetime.now(clock.UTC) + timedelta(days=1))
    assert len(health.copies()) == health.KEEP
    with sqlite3.connect(health.copies()[-1]) as copy:
        assert copy.execute("SELECT title FROM tasks").fetchone()[0] == "Keep me"
    copy.close()
    api.post("/api/privacy/erase", json={"word": "ERASE"})
    assert health.copies() == []


def test_recovery_is_noted_only_after_a_crash(cfg: config.Config) -> None:
    head = {"Authorization": f"Bearer {TOKEN}"}
    with TestClient(create_app(cfg, background=False), headers=head) as c:
        assert c.get("/api/health").json()["last_recovery"] is None
    db.close()
    with TestClient(create_app(cfg, background=False), headers=head) as c:
        assert c.get("/api/health").json()["last_recovery"] is None  # it was closed properly
    db.set_kv("open", True)  # as if the power went off
    db.close()
    with TestClient(create_app(cfg, background=False), headers=head) as c:
        assert c.get("/api/health").json()["last_recovery"]["ms"] >= 0
    db.close()


def test_ten_thousand_audit_lines_and_runs_stay_quick(api: TestClient) -> None:
    with db.tx():
        for n in range(10_000):
            audit.write("Calendar assistant", f"Step {n}", "allowed")
            db.insert("runs", kind="chat", title=f"Run {n}", status="done", started_at=clock.iso(clock.now()))
    first = db.scalar("SELECT MIN(id) FROM runs")
    for path, last in (("/api/audit?size=100&page=100", "Step 0"), ("/api/runs?size=30&page=334", "Run 0")):
        took = []
        for _ in range(5):
            started = time.perf_counter()
            got = api.get(path).json()
            took.append(time.perf_counter() - started)
        assert got["total"] >= 10_000
        assert last in json.dumps(got["items"])
        assert min(took) < 0.2, f"{path} took {min(took):.2f} s"
    assert api.get(f"/api/runs/{first}").status_code == 200
