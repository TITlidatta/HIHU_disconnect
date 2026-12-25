"""Rules: who may do what, where. They are settings, not code. The strictest rule that fits decides."""

from __future__ import annotations

import fnmatch
from dataclasses import dataclass
from typing import Any, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import clock, config, db
from ..errors import conflict, invalid, not_found
from . import assistants, audit, files

router = APIRouter()
SCHEMA = """
CREATE TABLE IF NOT EXISTS rules(
  id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT NOT NULL, action TEXT NOT NULL, area TEXT NOT NULL, place TEXT NOT NULL,
  decision TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL);
"""
Action = Literal["any", "read", "write", "delete", "send"]
Decide = Literal["allow", "ask", "block"]
KINDS = {
    "any": {"read", "create", "change", "delete", "send"},
    "read": {"read"},
    "write": {"create", "change"},
    "delete": {"delete"},
    "send": {"send"},
}
AREAS = ["any", "tasks", "notes", "calendar", "files", "documents", "memory", "email", "tools"]
FIRST = [
    ("*", "read", "any", "*", "allow"),
    ("*", "write", "any", "*", "allow"),
    ("*", "send", "any", "*", "ask"),
    ("*", "delete", "any", "*", "ask"),
]
# When no rule fits, reading and writing in Lumi is fine, and what cannot be taken back needs a yes.
OTHERWISE: dict[str, Decide] = {
    "read": "allow",
    "create": "allow",
    "change": "allow",
    "delete": "ask",
    "send": "ask",
}
STRICT = {"allow": 0, "ask": 1, "block": 2}


def setup() -> None:
    if db.get_kv("rules_ready"):
        return
    for who, action, area, place, decision in FIRST:
        db.insert(
            "rules", who=who, action=action, area=area, place=place, decision=decision, updated_at=clock.iso()
        )
    db.set_kv("rules_ready", True)


@dataclass
class Verdict:
    decision: Decide
    rule: str  # "R3", or what else decided
    words: str


def words_of(r: dict[str, Any]) -> str:
    who = "All assistants" if r["who"] == "*" else r["who"]
    what = {
        "any": "Everything",
        "read": "Read",
        "write": "Create and change",
        "delete": "Delete",
        "send": "Send to other people",
    }[r["action"]]
    area = "" if r["area"] == "any" else f" ({r['area']})"
    place = "" if r["place"] == "*" else f" in {r['place']}"
    return f"{who}: {what}{area}{place}"


def fits(r: dict[str, Any], who: str, kind: str, area: str, places: list[str]) -> bool:
    if r["who"] not in ("*", who) or kind not in KINDS[r["action"]] or r["area"] not in ("any", area):
        return False
    pattern = r["place"].lower().replace("\\", "/")
    return any(fnmatch.fnmatchcase(p.lower().replace("\\", "/"), pattern) for p in places or [""])


def decide(
    who: str,
    kind: str,
    area: str,
    places: list[str],
    extra: list[dict[str, Any]] | None = None,
    skip: int | None = None,
) -> Verdict:
    found = [
        r
        for r in [*db.rows("SELECT * FROM rules WHERE enabled=1 ORDER BY id"), *(extra or [])]
        if r["id"] != skip and fits(r, who, kind, area, places)
    ]
    if not found:
        return Verdict(OTHERWISE[kind], "Default", "No rule fits this action")
    r = max(found, key=lambda x: STRICT[x["decision"]])
    return Verdict(r["decision"], f"R{r['id']}" if r["id"] else "This rule", words_of(r))


# ---- routes ----
class RuleIn(BaseModel):
    who: str = "*"
    action: Action = "any"
    area: str = "any"
    place: str = Field("*", max_length=500)
    decision: Decide = "ask"
    enabled: bool = True


class RuleEdit(RuleIn):
    version: int


class Sample(BaseModel):
    who: str
    kind: Literal["read", "create", "change", "delete", "send"]
    area: str = "any"
    place: str = ""


class Test(BaseModel):
    rule: RuleIn
    rule_id: int | None = None
    sample: Sample


def _names() -> list[str]:
    fixed = ["Meeting notes", "Documents", "Email assistant", "Presentation assistant"]
    return [*(a["name"] for a in assistants.list_assistants()["items"]), *fixed]


def _check(data: RuleIn) -> None:
    if data.who != "*" and data.who not in _names():
        raise invalid("who", "This assistant does not exist")
    if data.area not in AREAS:
        raise invalid("area", "Unknown area")
    place = data.place.strip()
    if not place:
        raise invalid("place", "Write * for anything")
    if place.count("[") > place.count("]"):
        raise invalid("place", "This pattern is not valid. Close the bracket or remove it")
    if place.count("]") > place.count("["):
        raise invalid("place", "This pattern is not valid. Open the bracket or remove it")
    if "[]" in place:
        raise invalid("place", "The brackets are empty. Put letters inside or remove them")


def _load(rule_id: int) -> db.Row:
    row = db.one("SELECT * FROM rules WHERE id=?", rule_id)
    if not row:
        raise not_found("rule")
    return row


def public(r: db.Row) -> dict[str, Any]:
    return {**r, "enabled": bool(r["enabled"]), "name": f"R{r['id']}", "words": words_of(r)}


@router.get("/rules")
def list_rules() -> dict[str, Any]:
    folders = files.folders()
    return {
        "items": [public(r) for r in db.rows("SELECT * FROM rules ORDER BY id")], "who": _names(), "areas": AREAS,
        "daily_limit": config.current.get("daily_limit"), "folders_rw": sum(f["mode"] == "rw" for f in folders), "folders_ro": sum(f["mode"] == "ro" for f in folders),
        "changed_at": db.scalar("SELECT MAX(updated_at) FROM rules"),
    }  # fmt: skip


@router.post("/rules", status_code=201)
def add_rule(data: RuleIn) -> dict[str, Any]:
    _check(data)
    rule_id = db.insert("rules", **{**data.model_dump(), "place": data.place.strip()}, updated_at=clock.iso())
    r = public(_load(rule_id))
    audit.write(
        "You", f"Add rule {r['name']}", "Allowed", detail=f"{r['words']} → {r['decision']}", link="/rules"
    )
    return r


@router.put("/rules/{rule_id}")
def edit_rule(rule_id: int, data: RuleEdit) -> dict[str, Any]:
    _check(data)
    with db.tx():
        now = _load(rule_id)
        if now["version"] != data.version:
            raise conflict("rule", public(now))
        db.update(
            "rules",
            rule_id,
            **{**data.model_dump(), "place": data.place.strip(), "version": data.version + 1},
            updated_at=clock.iso(),
        )
        r = public(_load(rule_id))
        audit.write(
            "You",
            f"Change rule {r['name']}",
            "Allowed",
            detail=f"{words_of(now)} → {now['decision']}. Now: {r['words']} → {r['decision']}{'' if r['enabled'] else ' (off)'}",
            link="/rules",
        )
    return r


@router.delete("/rules/{rule_id}")
def delete_rule(rule_id: int) -> dict[str, bool]:
    r = public(_load(rule_id))
    db.run("DELETE FROM rules WHERE id=?", rule_id)
    audit.write(
        "You", f"Delete rule {r['name']}", "Allowed", detail=f"{r['words']} → {r['decision']}", link="/rules"
    )
    return {"ok": True}


@router.post("/rules/test")
def test_rule(data: Test) -> dict[str, Any]:
    """What would happen to a sample action if this rule was saved. Nothing is done."""
    _check(data.rule)
    draft = {**data.rule.model_dump(), "id": data.rule_id or 0, "place": data.rule.place.strip()}
    s = data.sample
    others = [r for r in db.rows("SELECT * FROM rules WHERE enabled=1") if r["id"] != data.rule_id]
    found = [
        r
        for r in [*others, *([draft] if data.rule.enabled else [])]
        if fits(r, s.who, s.kind, s.area, [s.place])
    ]
    matches = data.rule.enabled and fits(draft, s.who, s.kind, s.area, [s.place])
    if not found:
        return {
            "decision": OTHERWISE[s.kind],
            "rule": "Default",
            "words": "No rule fits this action",
            "matches": False,
        }
    top = max(found, key=lambda x: (STRICT[x["decision"]], x is draft))
    return {
        "decision": top["decision"],
        "rule": f"R{top['id']}" if top["id"] else "This rule",
        "words": words_of(top),
        "matches": matches,
    }
