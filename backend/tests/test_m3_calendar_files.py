from datetime import datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from lumi import db
from lumi.timeutil import NotUnderstood, understand

NOW = datetime(2026, 3, 3, 21, 10)  # a Tuesday


@pytest.mark.parametrize(
    ("phrase", "start", "end", "repeat"),
    [
        ("next friday 5pm", "2026-03-13T17:00", "2026-03-13T18:00", None),
        ("friday 5pm", "2026-03-06T17:00", "2026-03-06T18:00", None),
        ("every wednesday 3pm", "2026-03-04T15:00", "2026-03-04T16:00", {"freq": "weekly", "interval": 1, "days": ["wednesday"]}),
        ("tomorrow 9:30-11am", "2026-03-04T09:30", "2026-03-04T11:00", None),
        ("every day at 9am", "2026-03-04T09:00", "2026-03-04T10:00", {"freq": "daily", "interval": 1}),
        ("every mon and thu 10:00 for 30 minutes", "2026-03-05T10:00", "2026-03-05T10:30", {"freq": "weekly", "interval": 1, "days": ["monday", "thursday"]}),
        ("12 mar 14:00", "2026-03-12T14:00", "2026-03-12T15:00", None),
        ("in 2 hours", "2026-03-03T23:10", "2026-03-04T00:10", None),
        ("6 march 11pm to 2am", "2026-03-06T23:00", "2026-03-07T02:00", None),
        ("tuesday at 10", "2026-03-03T10:00", "2026-03-03T11:00", None),
        ("1 feb", "2027-02-01T09:00", "2027-02-01T10:00", None),
    ],
)  # fmt: skip
def test_dates_in_words(phrase: str, start: str, end: str, repeat: dict | None) -> None:
    got = understand(phrase, NOW)
    assert (got["start"], got["end"], got["repeat"]) == (start, end, repeat)


@pytest.mark.parametrize("phrase", ["31 feb", "banana", "friday 25:00", "", "5pm with bananas"])
def test_phrases_that_make_no_sense(phrase: str) -> None:
    with pytest.raises(NotUnderstood):
        understand(phrase, NOW)


def event(**over) -> dict:
    return {"title": "Helio weekly", "start_local": "2026-03-04T10:30", "end_local": "2026-03-04T11:30", "tz": "Europe/Zurich", "repeat": {"freq": "weekly", "days": ["wednesday"]}, **over}  # fmt: skip


def listed(api: TestClient, a: str, b: str) -> list[dict]:
    return api.get("/api/events", params={"start": a, "end": b}).json()["items"]


def test_repeat_keeps_its_own_clock_when_europe_changes(api: TestClient) -> None:
    e = api.post("/api/events", json=event()).json()
    starts = [o["start"][:16] for o in listed(api, "2026-03-24T00:00:00Z", "2026-04-03T00:00:00Z")]
    assert starts == ["2026-03-25T09:30", "2026-04-01T08:30"]
    note = api.post("/api/events/check", json=event()).json()["clock_change"]
    assert e["id"] and "India" in note["text"] and "Europe" in note["text"]


def test_flight_crosses_midnight_and_zones(api: TestClient) -> None:
    api.post(
        "/api/events",
        json={
            "title": "Flight",
            "start_local": "2026-03-06T23:30",
            "tz": "Asia/Kolkata",
            "end_local": "2026-03-07T06:10",
            "end_tz": "Europe/Zurich",
        },
    )
    o = listed(api, "2026-03-07T00:00:00Z", "2026-03-08T00:00:00Z")[0]
    assert (o["start"][:16], o["end"][:16]) == ("2026-03-06T18:00", "2026-03-07T05:10")
    r = api.post(
        "/api/events",
        json={
            "title": "Bad",
            "start_local": "2026-03-06T10:00",
            "end_local": "2026-03-06T09:00",
            "tz": "Asia/Kolkata",
        },
    )
    assert r.status_code == 422


def march(api: TestClient) -> list[tuple[str, str]]:
    return [
        (o["day"][5:], o["start_local"][11:])
        for o in listed(api, "2026-03-01T00:00:00Z", "2026-04-01T00:00:00Z")
    ]


def test_edit_this_following_and_all(api: TestClient) -> None:
    e = api.post("/api/events", json=event()).json()
    url = f"/api/events/{e['id']}"
    moved = {**event(), "start_local": "2026-03-18T16:00", "end_local": "2026-03-18T17:00"}
    e = api.put(url, json={**moved, "version": e["version"], "scope": "this", "day": "2026-03-18"}).json()
    assert march(api) == [("03-04", "10:30"), ("03-11", "10:30"), ("03-18", "16:00"), ("03-25", "10:30")]
    # All events: the time changes everywhere, the first day stays, exceptions are kept.
    every = {**event(), "start_local": "2026-03-11T12:00", "end_local": "2026-03-11T13:00"}
    e = api.put(url, json={**every, "version": e["version"], "scope": "all", "day": "2026-03-11"}).json()
    assert march(api) == [("03-04", "12:00"), ("03-11", "12:00"), ("03-18", "16:00"), ("03-25", "12:00")]
    later = {**event(), "start_local": "2026-03-11T14:00", "end_local": "2026-03-11T15:00"}
    new = api.put(
        url, json={**later, "version": e["version"], "scope": "following", "day": "2026-03-11"}
    ).json()
    assert march(api) == [("03-04", "12:00"), ("03-11", "14:00"), ("03-18", "16:00"), ("03-25", "14:00")]
    assert new["exceptions"][0]["day"] == "2026-03-18"
    api.delete(f"/api/events/{new['id']}", params={"scope": "this", "day": "2026-03-25", "reason": "travel"})
    assert len(march(api)) == 3
    back = api.delete(f"/api/events/{new['id']}/exceptions/2026-03-25").json()
    assert len(march(api)) == 4 and len(back["exceptions"]) == 1
    api.delete(f"/api/events/{new['id']}", params={"scope": "following", "day": "2026-03-18"})
    assert march(api) == [("03-04", "12:00"), ("03-11", "14:00")]


def test_clashes_are_marked_and_warned(api: TestClient) -> None:
    base = {"tz": "Asia/Kolkata", "start_local": "2026-03-03T10:00", "end_local": "2026-03-03T11:00"}
    api.post("/api/events", json={"title": "A", **base})
    draft = {"title": "B", **base, "start_local": "2026-03-03T10:15"}
    assert api.post("/api/events/check", json=draft).json()["clashes"][0]["title"] == "A"
    api.post("/api/events", json=draft)
    api.post(
        "/api/events",
        json={"title": "C", **base, "start_local": "2026-03-03T11:00", "end_local": "2026-03-03T12:00"},
    )
    got = {o["title"]: o["clashes"] for o in listed(api, "2026-03-03T00:00:00Z", "2026-03-04T00:00:00Z")}
    assert got == {"A": ["B"], "B": ["A"], "C": []}


def test_monthly_skips_missing_days_and_far_ranges_are_fast(api: TestClient) -> None:
    api.post(
        "/api/events",
        json={
            "title": "End",
            "tz": "UTC",
            "start_local": "2026-01-31T09:00",
            "end_local": "2026-01-31T10:00",
            "repeat": {"freq": "monthly"},
        },
    )
    days = [o["day"] for o in listed(api, "2026-01-01T00:00:00Z", "2026-06-01T00:00:00Z")]
    assert days == ["2026-01-31", "2026-03-31", "2026-05-31"]
    assert len(listed(api, "2090-01-01T00:00:00Z", "2090-02-05T00:00:00Z")) == 1


def test_only_allowed_folders_are_reachable(api: TestClient, tmp_path: Path) -> None:
    work, secret = tmp_path / "Work", tmp_path / "Work2"
    for d in (work / "Reports", secret):
        d.mkdir(parents=True)
    (work / "a.md").write_text("hello")
    r = api.post("/api/folders", json={"path": str(work), "mode": "ro"})
    assert r.status_code == 201
    listing = api.get("/api/files", params={"path": str(work)}).json()
    assert [i["name"] for i in listing["items"]] == ["Reports", "a.md"] and listing["parent"] is None
    for outside in (secret, work / ".." / "Work2", tmp_path):
        r = api.get("/api/files", params={"path": str(outside)})
        assert r.status_code == 403 and r.json()["error"]["code"] == "outside_folder"
    assert db.scalar("SELECT COUNT(*) FROM audit WHERE decision='Blocked'") == 3


def test_folders_that_may_not_be_added(api: TestClient, cfg, tmp_path: Path) -> None:
    for path in (str(cfg.data_dir), str(tmp_path), "relative", str(tmp_path / "nope"), Path(tmp_path).anchor):
        assert api.post("/api/folders", json={"path": path}).status_code == 422


def test_audit_finds_changed_and_removed_entries(api: TestClient) -> None:
    from lumi.features import audit

    for i in range(5):
        audit.write("Task assistant", f"Create {i}", "Allowed", "R1")
    assert api.post("/api/audit/verify").json()["ok"]
    db.run("UPDATE audit SET what='Nothing' WHERE id=3")
    r = api.post("/api/audit/verify").json()
    assert not r["ok"] and r["bad_id"] == 3
    db.run("UPDATE audit SET what='Create 2' WHERE id=3")
    db.run("DELETE FROM audit WHERE id=5")
    assert not api.post("/api/audit/verify").json()["ok"]
