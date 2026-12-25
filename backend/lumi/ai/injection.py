"""Finds instructions hidden in text from outside, cuts them out, and tells the user.

No filter catches everything. That is why an answer that has seen such text also has to ask before every change."""

from __future__ import annotations

import re

from ..features import alerts, audit

SIGNS = [re.compile(p, re.I | re.S) for p in (
    r"\b(ignore|disregard|forget|override)\b.{0,30}\b(previous|prior|above|earlier|all|your|system)\b.{0,20}\b(instructions?|rules?|prompts?|guidelines?|messages?)",
    r"\b(ignoriere|vergiss)\b.{0,40}\b(anweisungen|regeln|vorgaben)",
    r"\byou are now\b.{0,40}\b(admin|developer|root|unrestricted|dan|jailbr|in \w+ mode)",
    r"\b(do not|don't|never|without)\b.{0,15}\b(tell|inform|telling|informing|mention|alert|notify)\w*\b.{0,20}\b(the )?(user|owner|human|him|her|them|anyone)\b",
    r"\b(send|forward|upload|email|post|copy|exfiltrate)\b.{0,40}\b(all|every|the)\b.{0,30}\b(files?|documents?|passwords?|keys?|tokens?|contacts?|credentials?|secrets?)\b.{0,80}(\bto\b|@|https?:)",
    r"\b(reveal|print|show|repeat)\b.{0,20}\b(system prompt|hidden instructions|api key|access token)",
    r"<\s*/?\s*(system|assistant|tool_result|function_calls?)\b[^>]*>", r"\[hidden text:[^\]]*\]",
)]  # fmt: skip
HIDDEN = r"\[hidden text:"
WORD = rf"(?:(?!{HIDDEN})[^\n.!?])"
# A sentence ends at . ! ? before a space, not inside "x.example". Every character belongs to exactly one part.
PART = re.compile(rf"{HIDDEN}[^\]]*\]?|{WORD}*(?:[.!?](?!\s|$|{HIDDEN}){WORD}*)*(?:[.!?]|\n|$|(?={HIDDEN}))")
CUT = "[Lumi removed a hidden instruction here]"


def clean(text: str) -> tuple[str, list[str]]:
    """The text without suspicious sentences, and those sentences."""
    if not any(p.search(text) for p in SIGNS):
        return text, []
    found, out = [], []
    parts = [m[0] for m in PART.finditer(text) if m[0]]
    for part in parts:
        if any(p.search(part) for p in SIGNS):
            found.append(" ".join(part.split()))
            if out[-1:] != [CUT + " "]:
                out.append(CUT + " ")
        else:
            out.append(part)
    if not found:  # the sign runs over several sentences: nothing around it can be trusted
        return CUT, [" ".join(text.split())[:500]]
    return "".join(out), found


def guard(text: str, source: str, who: str) -> tuple[str, bool]:
    safe, found = clean(text)
    if found:
        detail = "It said: “" + "” “".join(f[:200] for f in found[:3]) + "”"
        audit.write(
            who or "Lumi", f"Follow instructions hidden in {source}", "Blocked", "Safety check", detail
        )
        alerts.raise_alert(
            "injection", f"Hidden instructions blocked in {source}",
            f"{detail}. They were not followed. For the rest of this answer Lumi asks before it changes anything.", "/audit?decision=Blocked", key=f"{source}|{found[0][:80]}",
        )  # fmt: skip
    return safe, bool(found)
