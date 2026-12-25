from fastapi.testclient import TestClient

from lumi import db


def add(api: TestClient, title: str, **more) -> dict:
    return api.post("/api/tasks", json={"title": title, **more}).json()


def test_backend_searches_sorts_and_pages(api: TestClient) -> None:
    for i in range(25):
        add(
            api,
            f"Task {i:02}",
            project="Alpha" if i % 2 else "Beacon",
            due_at=f"2026-03-{i + 1:02}T10:00:00Z",
        )
    add(api, "100% done_deal")
    page = api.get("/api/tasks", params={"size": 10, "page": 2, "sort": "due"}).json()
    assert [t["title"] for t in page["items"]][:2] == ["Task 10", "Task 11"] and page["total"] == 26
    assert api.get("/api/tasks", params={"project": "Alpha"}).json()["total"] == 12
    assert api.get("/api/tasks", params={"q": "0% d"}).json()["total"] == 1
    assert api.get("/api/tasks", params={"q": "k_1"}).json()["total"] == 0


def test_invalid_input_names_the_field(api: TestClient) -> None:
    r = api.post("/api/tasks", json={"title": " ", "due_at": "2026-02-31T10:00:00Z"})
    assert r.json()["error"]["fields"] == {
        "title": "Give the task a title",
        "due_at": "That date does not exist",
    }


def test_a_retried_save_never_makes_a_duplicate(api: TestClient) -> None:
    h = {"Idempotency-Key": "k1"}
    a = api.post("/api/tasks", json={"title": "Once"}, headers=h).json()
    b = api.post("/api/tasks", json={"title": "Once"}, headers=h).json()
    assert a["id"] == b["id"] and db.scalar("SELECT COUNT(*) FROM tasks") == 1


def test_idempotent_replay_needs_the_token(api: TestClient) -> None:
    api.post("/api/tasks", json={"title": "Secret"}, headers={"Idempotency-Key": "k"})
    r = api.post("/api/tasks", json={}, headers={"Idempotency-Key": "k", "Authorization": "Bearer x"})
    assert r.status_code == 401 and "Secret" not in r.text


def test_a_lost_race_returns_the_other_version(api: TestClient) -> None:
    n = api.post("/api/notes", json={"title": "Plan", "body": "a"}).json()
    api.put(f"/api/notes/{n['id']}", json={"title": "Plan", "body": "theirs", "version": 1})
    r = api.put(f"/api/notes/{n['id']}", json={"title": "Plan", "body": "mine", "version": 1})
    assert r.status_code == 409 and r.json()["error"]["current"]["body"] == "theirs"


def test_note_history_and_restore(api: TestClient) -> None:
    n = api.post("/api/notes", json={"title": "Plan", "body": "one"}).json()
    url = f"/api/notes/{n['id']}"
    api.put(url, json={"title": "Plan", "body": "two", "version": 1})
    # A second quick autosave joins the entry before it.
    api.put(url, json={"title": "Plan", "body": "three", "version": 2})
    assert [v["version"] for v in api.get(url + "/versions").json()["items"]] == [3, 1]
    back = api.post(url + "/versions/1/restore").json()
    assert back["body"] == "one" and back["version"] == 4
    items = api.get(url + "/versions").json()["items"]
    assert [v["body"] for v in items] == ["one", "three", "one"] and items[0]["reason"] == "restored v1"


def test_note_search_marks_matches_and_survives_odd_input(api: TestClient) -> None:
    api.post("/api/notes", json={"title": "Alpha", "body": "The cutover window is Saturday"})
    api.post("/api/notes", json={"title": "योजना", "body": "कटओवर <script>alert(1)</script>"})
    hit = api.get("/api/notes", params={"q": "cutov"}).json()["items"][0]
    assert "\x01cutover\x02" in hit["snippet"]
    assert api.get("/api/notes", params={"q": "योजना"}).json()["total"] == 1
    for odd in ['"', "AND OR (", "a* -b", "🚀"]:
        assert api.get("/api/notes", params={"q": odd}).status_code == 200


def test_trash_and_restore(api: TestClient) -> None:
    t = add(api, "Call dentist")
    api.delete(f"/api/tasks/{t['id']}")
    assert api.get("/api/tasks", params={"status": "all"}).json()["total"] == 0
    assert api.get("/api/trash").json()["items"][0]["title"] == "Call dentist"
    api.post(f"/api/trash/task/{t['id']}/restore")
    assert api.get("/api/tasks").json()["total"] == 1
