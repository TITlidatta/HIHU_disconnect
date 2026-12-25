"""Hides personal details before text leaves this computer, and puts them back in the answer.

The same person or address gets the same stand-in within one chat, so the model can still follow who is who."""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable

from .. import clock, db

EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
CARD = re.compile(r"(?<![\d.])(?:\d[ -]?){13,19}(?![\d.])")
PHONE = re.compile(r"(?<![\w.:/-])(?:\+\d{1,3}[\s-]?)?(?:\(?\d{2,5}\)?[\s-]?){2,4}\d{2,4}(?![\w:/-]|\.\d)")
TOKEN = re.compile(r"\[(?:EMAIL|CARD|PHONE|PERSON)_\d+\]")
OPEN = re.compile(r"\[[A-Z_\d]{0,14}$")


def _luhn(text: str) -> bool:
    digits = [int(c) for c in text if c.isdigit()][::-1]
    return sum(d if i % 2 == 0 else sum(divmod(d * 2, 10)) for i, d in enumerate(digits)) % 10 == 0


def _is_phone(text: str) -> bool:
    digits = sum(c.isdigit() for c in text)
    # Dates and plain large numbers are not phone numbers.
    dated = re.match(r"^\(?(19|20)\d\d[\s-]\d\d?[\s-]\d\d?", text)
    return (
        9 <= digits <= 15
        and not dated
        and (text.startswith("+") or bool(re.search(r"[\s()-]", text)) or digits == 10)
    )


class Masker:
    def __init__(self, scope: str) -> None:
        self.scope = scope
        rows = db.rows("SELECT token, value FROM masks WHERE scope=? ORDER BY rowid", scope)
        self.to_value = {r["token"]: r["value"] for r in rows}
        self.to_token = {v.lower(): t for t, v in self.to_value.items()}
        self.hidden: Counter[str] = Counter()
        names = sorted(
            {r["name"] for r in db.rows("SELECT name FROM people WHERE hide=1")}, key=len, reverse=True
        )
        self.names = (
            re.compile(r"(?<!\w)(?:" + "|".join(map(re.escape, names)) + r")(?!\w)", re.I) if names else None
        )

    def _swap(self, kind: str, value: str) -> str:
        token = self.to_token.get(value.lower())
        if token is None:
            n = sum(t.startswith(f"[{kind}_") for t in self.to_value) + 1
            token = f"[{kind}_{n}]"
            self.to_value[token], self.to_token[value.lower()] = value, token
            db.run(
                "INSERT OR IGNORE INTO masks VALUES(?,?,?,?,?)", self.scope, token, value, kind, clock.iso()
            )
        self.hidden[kind] += 1
        return token

    def mask(self, text: str) -> str:
        def sub(pattern: re.Pattern[str], kind: str, ok: Callable[[str], bool] = lambda _: True) -> None:
            nonlocal text
            text = pattern.sub(lambda m: self._swap(kind, m[0].strip()) if ok(m[0].strip()) else m[0], text)

        sub(EMAIL, "EMAIL")
        sub(CARD, "CARD", _luhn)
        sub(PHONE, "PHONE", _is_phone)
        if self.names:
            sub(self.names, "PERSON")
        return text

    def unmask(self, text: str) -> str:
        return TOKEN.sub(lambda m: self.to_value.get(m[0], m[0]), text)

    def deep(self, value: object, fn: Callable[[str], str]) -> object:
        if isinstance(value, str):
            return fn(value)
        if isinstance(value, dict):
            return {k: self.deep(v, fn) for k, v in value.items()}
        return [self.deep(v, fn) for v in value] if isinstance(value, list) else value


class StreamUnmasker:
    """Holds back a stand-in that is only half received, so "[EMA" never reaches the screen."""

    def __init__(self, masker: Masker) -> None:
        self.masker, self.held = masker, ""

    def feed(self, text: str) -> str:
        text = self.held + text
        m = OPEN.search(text)
        self.held = m[0] if m else ""
        return self.masker.unmask(text[: m.start()] if m else text)

    def rest(self) -> str:
        text, self.held = self.held, ""
        return text
