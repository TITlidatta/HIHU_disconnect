"""What was hidden from the models."""

from __future__ import annotations

SCHEMA = """
CREATE TABLE IF NOT EXISTS people(
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, email TEXT NOT NULL DEFAULT '', hide INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS masks(
  scope TEXT NOT NULL, token TEXT NOT NULL, value TEXT NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(scope, token));
CREATE TABLE IF NOT EXISTS privacy_log(
  id TEXT PRIMARY KEY, at TEXT NOT NULL, purpose TEXT NOT NULL, assistant TEXT NOT NULL, scope TEXT NOT NULL,
  text TEXT NOT NULL, counts TEXT NOT NULL);
"""
