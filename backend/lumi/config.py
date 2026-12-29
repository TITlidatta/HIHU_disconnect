"""Settings and where each value comes from: command line > environment > settings file > default."""

from __future__ import annotations

import json
import os
import re
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from dotenv import dotenv_values

from .errors import ApiError

ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT / ".env"
AI_URL = "https://aicp.us.deloitte.com/v1"  # speaks the OpenAI chat completions format


@dataclass(frozen=True)
class Setting:
    key: str
    label: str
    default: Any
    kind: str = "text"  # text | int | number | time | choice | zone | bool
    restart: bool = False
    locked: bool = False  # only .env or the command line may change it
    low: float = 0
    high: float = 0
    options: tuple[str, ...] = ()

    @property
    def env(self) -> str:
        return "LUMI_" + self.key.upper()

    def check(self, raw: Any) -> Any:
        text = str(raw).strip()
        if self.kind in ("int", "number"):
            try:
                value = int(text) if self.kind == "int" else float(text)
            except ValueError:
                value = None
            if value is None or not self.low <= value <= self.high:
                what = "a whole number" if self.kind == "int" else "a number"
                raise ValueError(f"Enter {what} between {self.low:g} and {self.high:g}")
            return value
        if self.kind == "time" and not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", text):
            raise ValueError("Enter a time such as 07:30")
        if self.kind == "choice" and text not in self.options:
            raise ValueError("Choose one of: " + ", ".join(self.options))
        if self.kind == "bool":
            if text.lower() not in ("true", "false", "1", "0"):
                raise ValueError("Choose true or false")
            return text.lower() in ("true", "1")
        if self.kind == "zone":
            try:
                ZoneInfo(text)
            except Exception:
                raise ValueError("Enter a time zone such as Asia/Kolkata") from None
        if not text:
            raise ValueError("This cannot be empty")
        return text


SETTINGS = [
    Setting("request_timeout", "Request time-out (seconds)", 30, "int", low=5, high=300),
    Setting("model_timeout", "Model time-out (seconds)", 60, "int", low=5, high=600),
    Setting("log_level", "Log level", "info", "choice", options=("debug", "info", "warning", "error")),
    Setting("user_name", "Your name", "Meera Iyer"),
    Setting("timezone", "Time zone", "Asia/Kolkata", "zone"),
    Setting("week_start", "Week starts on", "monday", "choice", options=("monday", "sunday", "saturday")),
    Setting("briefing_time", "Daily briefing time", "07:30", "time"),
    Setting("monthly_budget", "Monthly budget (USD)", 40.0, "number", low=0.5, high=100000),
    Setting("daily_limit", "Daily spend limit per assistant (USD)", 2.0, "number", low=0.01, high=10000),
    Setting("approval_minutes", "Approval expires after (minutes)", 5, "int", low=1, high=120),
    Setting("trash_days", "Days in Trash before removal", 30, "int", low=1, high=365),
    Setting("allow_reveal", "Allow showing hidden personal details", True, "bool"),
    Setting("max_parallel_jobs", "Max parallel background jobs", 2, "int", restart=True, low=1, high=16),
    Setting("embedding_model", "Embedding model", "sentence-transformers/all-MiniLM-L6-v2", restart=True),
    Setting("port", "API port", 8000, "int", restart=True, low=1024, high=65535),
    Setting(
        "cors_origins",
        "Allowed browser addresses (CORS)",
        "http://localhost:5173,http://127.0.0.1:5173",
        restart=True,
    ),
    Setting("data_dir", "Data folder", str(ROOT / "data"), restart=True, locked=True),
]
BY_KEY = {s.key: s for s in SETTINGS}


@dataclass
class Config:
    env: dict[str, str]
    cli: dict[str, Any] = field(default_factory=dict)
    file: dict[str, Any] = field(default_factory=dict)
    booted: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.data_dir = Path(self._outside("data_dir") or BY_KEY["data_dir"].default).resolve()
        if self.settings_file.exists():
            self.file = json.loads(self.settings_file.read_text("utf-8"))
        # "Needs restart" settings keep the value the process started with.
        self.booted = {s.key: self._resolve(s) for s in SETTINGS if s.restart}

    @property
    def settings_file(self) -> Path:
        return self.data_dir / "settings.json"

    def _outside(self, key: str) -> Any:
        return self.cli.get(key) or self.env.get("LUMI_" + key.upper()) or None

    def _resolve(self, s: Setting) -> Any:
        raw = self._outside(s.key) or self.file.get(s.key, s.default)
        try:
            return s.check(raw)
        except ValueError as e:
            raise SystemExit(f"Setting {s.env} is not valid: {e}") from None

    def get(self, key: str) -> Any:
        return self.booted[key] if key in self.booted else self._resolve(BY_KEY[key])

    def source(self, key: str) -> str:
        if self.cli.get(key):
            return "command line"
        if self.env.get("LUMI_" + key.upper()):
            return "env"
        return "file" if key in self.file else "default"

    def describe(self) -> list[dict[str, Any]]:
        out = []
        for s in SETTINGS:
            source = self.source(s.key)
            saved = self._resolve(s)
            out.append({
                "key": s.key, "label": s.label, "kind": s.kind, "options": list(s.options), "source": source,
                "value": str(saved).lower() if s.kind == "bool" else f"{saved:g}" if s.kind == "number" else str(saved),
                "default": str(s.default), "needs_restart": s.restart,
                "waiting_for_restart": s.restart and self.booted[s.key] != saved,
                "locked": s.locked or source in ("env", "command line"), "env_name": s.env,
            })  # fmt: skip
        return out

    def change(self, values: dict[str, Any]) -> None:
        """Check everything first, then save. A null value goes back to the default."""
        fields: dict[str, str] = {}
        clean: dict[str, Any] = {}
        for key, raw in values.items():
            s = BY_KEY.get(key)
            if s is None:
                fields[key] = "Unknown setting"
            elif s.locked or self.source(key) in ("env", "command line"):
                fields[key] = f"Set by {s.env}. Change it in the .env file"
            elif raw is not None:
                try:
                    clean[key] = s.check(raw)
                except ValueError as e:
                    fields[key] = str(e)
        if fields:
            raise ApiError(
                422,
                "invalid",
                "Some settings are not valid. Nothing was saved.",
                "Fix the marked fields.",
                fields=fields,
            )
        self.file = {k: v for k, v in {**self.file, **clean}.items() if values.get(k, v) is not None}
        self.data_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.settings_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.file, indent=2), "utf-8")
        tmp.replace(self.settings_file)

    @property
    def token(self) -> str:
        return self.env.get("LUMI_TOKEN", "")

    @property
    def api_key(self) -> str:
        return self.env.get("AICP_API_KEY", "").strip()


ENV_TEMPLATE = """# Lumi: the only env file. It is git-ignored, never commit it.
# Paste your generated key for https://aicp.us.deloitte.com, then restart Lumi.
AICP_API_KEY=
# The access token the Connect screen asks for. Created for you; change it if you like.
LUMI_TOKEN={token}
# Optional: any setting can be fixed here, for example LUMI_PORT=8000 or LUMI_DATA_DIR=D:/LumiData
"""


def load(cli: dict[str, Any] | None = None) -> Config:
    if not ENV_FILE.exists():
        ENV_FILE.write_text(ENV_TEMPLATE.format(token=secrets.token_urlsafe(24)), "utf-8")
    from_file = {k: v for k, v in dotenv_values(ENV_FILE).items() if v}
    outside = {k: v for k, v in os.environ.items() if k.startswith("LUMI_") or k == "AICP_API_KEY"}
    config = Config(env={**from_file, **{k: v for k, v in outside.items() if v}}, cli=cli or {})
    if not config.token:
        raise SystemExit(f"LUMI_TOKEN is missing. Add a line LUMI_TOKEN=<any long text> to {ENV_FILE}")
    return config


current: Config = None  # type: ignore[assignment]  # set by app.create_app
