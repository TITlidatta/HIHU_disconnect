from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from lumi import clock, config, db
from lumi.ai import embed, gateway
from lumi.app import create_app

from .fakes import Script, fake_vectors

TOKEN = "test-token"


@pytest.fixture
def cfg(tmp_path: Path) -> config.Config:
    return config.Config(
        env={"LUMI_TOKEN": TOKEN, "LUMI_DATA_DIR": str(tmp_path / "data"), "ANTHROPIC_API_KEY": "test-key"}
    )


@pytest.fixture
def api(cfg: config.Config) -> Iterator[TestClient]:
    app = create_app(cfg, background=False)
    with TestClient(
        app, headers={"Authorization": f"Bearer {TOKEN}"}, raise_server_exceptions=False
    ) as client:
        yield client
    clock.travel(timedelta())
    db.close()


@pytest.fixture
def model(no_real_model: None, monkeypatch: pytest.MonkeyPatch) -> Script:
    script = Script()
    monkeypatch.setattr(gateway, "factory", script)
    return script


@pytest.fixture(autouse=True)
def no_real_model(monkeypatch: pytest.MonkeyPatch) -> None:
    def never(model_id: str, max_tokens: int) -> None:
        raise AssertionError("A test tried to reach a real model")

    monkeypatch.setattr(embed, "vectors", fake_vectors)
    monkeypatch.setattr(embed, "loaded", lambda: True)
    monkeypatch.setattr(gateway, "real_model", never)
    monkeypatch.setattr(gateway, "factory", never)
