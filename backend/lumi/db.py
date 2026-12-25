"""A thin layer over SQLite: one connection per thread, re-entrant transactions, revisions."""

from __future__ import annotations

import json
import secrets
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

Row = dict[str, Any]

BASE_SCHEMA = """
CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS revisions(name TEXT PRIMARY KEY, n INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS idempotency(key TEXT PRIMARY KEY, status INTEGER, body BLOB, at TEXT);
"""

_path = ""
_local = threading.local()


def init(path: Path | str, schemas: list[str]) -> None:
    global _path
    _path = str(path)
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    for schema in [BASE_SCHEMA, *schemas]:
        conn().executescript(schema)


def conn() -> sqlite3.Connection:
    if getattr(_local, "path", None) != _path:
        close()
        c = sqlite3.connect(_path, isolation_level=None, check_same_thread=False, timeout=10)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA synchronous=NORMAL")
        c.execute("PRAGMA foreign_keys=ON")
        _local.conn, _local.path, _local.depth = c, _path, 0
    return _local.conn


def close() -> None:
    if getattr(_local, "conn", None) is not None:
        _local.conn.close()
    _local.conn, _local.path = None, None


def rows(sql: str, *args: Any) -> list[Row]:
    return [dict(r) for r in conn().execute(sql, args)]


def one(sql: str, *args: Any) -> Row | None:
    r = conn().execute(sql, args).fetchone()
    return dict(r) if r else None


def scalar(sql: str, *args: Any) -> Any:
    r = conn().execute(sql, args).fetchone()
    return r[0] if r else None


def run(sql: str, *args: Any) -> sqlite3.Cursor:
    return conn().execute(sql, args)


def insert(table: str, **values: Any) -> int:
    cols = ",".join(values)
    marks = ",".join("?" * len(values))
    return run(f"INSERT INTO {table}({cols}) VALUES({marks})", *map(_plain, values.values())).lastrowid or 0


def update(table: str, key: Any, **values: Any) -> int:
    sets = ",".join(f"{k}=?" for k in values)
    return run(f"UPDATE {table} SET {sets} WHERE id=?", *map(_plain, values.values()), key).rowcount


def _plain(value: Any) -> Any:
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return int(value) if isinstance(value, bool) else value


@contextmanager
def tx() -> Iterator[None]:
    """All or nothing. Nested blocks join the outer one. Never await inside."""
    c = conn()
    if _local.depth == 0:
        c.execute("BEGIN IMMEDIATE")
    _local.depth += 1
    try:
        yield
    except BaseException:
        _local.depth -= 1
        if _local.depth == 0:
            c.execute("ROLLBACK")
        raise
    _local.depth -= 1
    if _local.depth == 0:
        c.execute("COMMIT")


def new_id(prefix: str) -> str:
    return prefix + secrets.token_hex(5)


def get_kv(key: str, default: Any = None) -> Any:
    raw = scalar("SELECT value FROM kv WHERE key=?", key)
    return default if raw is None else json.loads(raw)


def set_kv(key: str, value: Any) -> None:
    run(
        "INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        key,
        json.dumps(value),
    )


def bump(name: str) -> None:
    """Say that a collection changed, so open screens can notice they are out of date."""
    run("INSERT INTO revisions VALUES(?,1) ON CONFLICT(name) DO UPDATE SET n=n+1", name)


def revision(name: str) -> int:
    return scalar("SELECT n FROM revisions WHERE name=?", name) or 0
