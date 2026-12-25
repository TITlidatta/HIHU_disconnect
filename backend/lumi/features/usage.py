"""One row per model try. Everything about money is summed from here."""

from __future__ import annotations

from typing import Any

from .. import db
from . import system

SCHEMA = """
CREATE TABLE IF NOT EXISTS calls(
  id TEXT PRIMARY KEY, at TEXT NOT NULL, purpose TEXT NOT NULL, assistant TEXT NOT NULL, message_id TEXT NOT NULL, run_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL, error TEXT NOT NULL, input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL, cost_nano INTEGER NOT NULL, ms INTEGER NOT NULL, estimated INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS calls_at ON calls(at);
CREATE INDEX IF NOT EXISTS calls_message ON calls(message_id);
CREATE INDEX IF NOT EXISTS calls_run ON calls(run_id);
"""


@system.contributors.append
def _status() -> dict[str, Any]:
    from ..ai.gateway import spent_today

    return {"cost_today_nano": spent_today()}


def of_message(message_id: str) -> dict[str, Any]:
    tries = db.rows("SELECT * FROM calls WHERE message_id=? ORDER BY at, rowid", message_id)
    return {
        "tries": tries, "cost_nano": sum(t["cost_nano"] for t in tries),
        "tokens": sum(t["input_tokens"] + t["output_tokens"] for t in tries),
    }  # fmt: skip
