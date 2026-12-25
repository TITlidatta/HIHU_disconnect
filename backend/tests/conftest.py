from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from lumi import clock, config, db
from lumi.app import create_app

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
