from fastapi.testclient import TestClient

from lumi import config


def test_wrong_token_is_told_apart_and_never_echoed(api: TestClient) -> None:
    r = api.get("/api/status", headers={"Authorization": "Bearer test-token "})
    ok = api.get("/api/status")
    assert ok.status_code == 200 and ok.json()["llm_key"] is True
    bad = api.get("/api/status", headers={"Authorization": "Bearer nope"})
    assert bad.status_code == 401 and bad.json()["error"]["code"] == "bad_token"
    assert "nope" not in bad.text and r.status_code in (200, 401)


def test_only_local_host_names_are_answered(api: TestClient) -> None:
    assert api.get("/api/status", headers={"Host": "evil.example"}).status_code == 400


def test_settings_say_where_values_come_from(api: TestClient) -> None:
    items = {s["key"]: s for s in api.get("/api/settings").json()["items"]}
    assert items["data_dir"]["source"] == "env" and items["data_dir"]["locked"]
    assert items["log_level"]["source"] == "default" and not items["log_level"]["needs_restart"]


def test_invalid_setting_saves_nothing(api: TestClient) -> None:
    r = api.put("/api/settings", json={"values": {"log_level": "debug", "max_parallel_jobs": "abc"}})
    assert r.status_code == 422
    assert r.json()["error"]["fields"] == {"max_parallel_jobs": "Enter a whole number between 1 and 16"}
    assert config.current.get("log_level") == "info"


def test_restart_settings_keep_running_value(api: TestClient) -> None:
    api.put("/api/settings", json={"values": {"max_parallel_jobs": "5", "briefing_time": "08:00"}})
    items = {s["key"]: s for s in api.get("/api/settings").json()["items"]}
    assert items["max_parallel_jobs"]["waiting_for_restart"] and config.current.get("max_parallel_jobs") == 2
    assert config.current.get("briefing_time") == "08:00"
    api.put("/api/settings", json={"values": {"briefing_time": None}})
    assert config.current.get("briefing_time") == "07:30"


def test_command_line_beats_env_beats_file(tmp_path) -> None:
    env = {"LUMI_TOKEN": "x", "LUMI_DATA_DIR": str(tmp_path), "LUMI_PORT": "8100"}
    assert config.Config(env=env).get("port") == 8100
    assert config.Config(env=env, cli={"port": "8200"}).get("port") == 8200
