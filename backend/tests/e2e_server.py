"""The real backend with a scripted model, for browser tests: python -m tests.e2e_server [port] [data folder]"""

from __future__ import annotations

import re
import sys
import tempfile

import uvicorn

from lumi import config
from lumi.ai import embed, gateway
from lumi.app import create_app

from .fakes import Script, fake_vectors


def main() -> None:
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8123
    data = sys.argv[2] if len(sys.argv) > 2 else tempfile.mkdtemp(prefix="lumi-e2e-")
    cfg = config.Config(
        env={
            "LUMI_TOKEN": "e2e-token",
            "LUMI_DATA_DIR": data,
            "ANTHROPIC_API_KEY": "none",
            "LUMI_PORT": str(port),
        }
    )
    script = Script(delay=0.03)
    script.answer = answer
    gateway.factory = script
    embed.vectors = fake_vectors
    app = create_app(cfg)
    try:
        from lumi import seed

        seed.load_seed()
    except ImportError:
        pass
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")


def answer(messages: list, model: str) -> object:
    """Adds a task when asked to, and otherwise writes a few sentences."""
    last = messages[-1]
    if str(messages[0].content).startswith("You answer questions from the user's own documents"):
        return from_documents(last.content)
    if str(messages[0].content).startswith("You decide which"):
        return who(str(messages[0].content), str(last.content))
    if (form := by_task(str(messages[0].content))) is not None:
        return form
    text = last.content if isinstance(last.content, str) else ""
    if last.type == "human" and "add a task" in text.lower():
        return [
            ("create_task", {"title": "Check the rollback plan", "due": "tomorrow 5pm", "project": "Alpha"})
        ]
    if last.type == "human" and "delete the first task" in text.lower():
        return [("search_tasks", {})]
    asked = str(next((m.content for m in reversed(messages) if m.type == "human"), ""))
    tried = any(c["name"] == "delete_task" for m in messages for c in getattr(m, "tool_calls", []))
    if last.type == "tool" and "delete" in asked and not tried and (found := re.search(r"\bid=(\S+)", text)):
        return [("delete_task", {"task_id": found[1].strip(",;)")})]
    if last.type == "tool":
        return "I added the task." if "added" in text.lower() or "created" in text.lower() else "Finished."
    return "Three things changed in the **Alpha** plan this week:\n\n- The cutover window moved.\n- Rollback now reopens writes after the smoke tests.\n- Rohan owns the dashboard switch."


marks = {"n": 0}
broken = {"actions": 1}  # the first run fails in one step, so it can be resumed


def by_task(head: str) -> object:
    """Fixed answers for the assistants that fill in a form."""
    if head.startswith("You mark the answer"):
        marks["n"] += 1
        return {
            "why": "It does what was asked, with a small gap.",
            "mark": (9, 8, 10, 7, 9, 8, 6)[marks["n"] % 7],
        }
    if "every decision" in head:
        return {"decisions": [{"text": "Keep the old cluster for 30 days", "line": 13}]}
    if "every action" in head:
        if broken["actions"]:
            broken["actions"] -= 1
            return TimeoutError()
        due = "2026-12-31T17:00"
        return {
            "actions": [
                {"title": "Send the new window to Helio Foods", "owner": "Meera", "due": due, "line": 9},
                {"title": "Fix the rollback page", "owner": "Rohan", "due": "", "line": 11},
            ]
        }
    if "main topics" in head:
        return {
            "topics": [
                {"name": "Partner webhooks", "decided": True, "line": 3},
                {"name": "Rollback owner", "decided": False, "line": 10},
            ]
        }
    if "Write a summary of the meeting" in head:
        return "The team cuts over on Saturday night and keeps the old cluster for 30 days. Helio Foods hears about it on Friday."
    if "short presentation" in head:
        points = ["Window 22:00 to 02:00 IST", "Rollback reopens writes", "Helio informed by Friday"]
        return {
            "title": "Alpha steering",
            "kicker": "Alpha · Steering",
            "slides": [
                {
                    "title": f"Cutover on Saturday night, part {i}",
                    "bullets": points,
                    "notes": "Say who is on call.",
                }
                for i in (1, 2, 3)
            ],
        }
    if "reply to an email" in head:
        return "Hi Priya,\n\n16:00 on Friday works for me. I will send the forecast before the call.\n\nThanks,\nMeera"
    if "Compare two things remembered" in head:
        return {"relation": "different", "merged": ""}
    return None


def who(head: str, text: str) -> dict:
    """Two assistants for a request about the week, nobody for a flight, otherwise the personal one."""
    if "flight" in text:
        return {"picks": [], "missing": "Lumi has no tool that can book flights."}
    if "week" in text:
        ids = re.findall(r"^- (\S+): ", head, re.M)
        return {
            "picks": [
                {"assistant": ids[0], "part": "Sort out my week", "why": "needs events and tasks"},
                {"assistant": ids[1], "part": "what the plan says", "why": "answers from what it knows"},
            ],
            "missing": "",
        }
    return {"picks": [{"assistant": "personal", "part": text.strip()[10:60], "why": "can use every tool"}], "missing": ""}  # fmt: skip


def from_documents(text: str) -> dict:
    """Quotes the first line of the first two passages, and calls them a contradiction."""
    parts = re.findall(
        r"Passage (\d+) \(file ([^,]+),[^\n]*\n(.+?)(?=\n\nPassage \d|\n</outside>)", text, re.S
    )
    quotes = [(int(n), max(body.splitlines(), key=len)[:120]) for n, _, body in parts[:2]]
    claims = [{"text": f"It says: {q}", "source": n, "quote": q} for n, q in quotes]
    clashes = [{"topic": "Cutover window", "source_a": quotes[0][0], "quote_a": quotes[0][1], "source_b": quotes[1][0], "quote_b": quotes[1][1]}] if len(quotes) > 1 else []  # fmt: skip
    return {"found": bool(claims), "claims": claims, "clashes": clashes}


if __name__ == "__main__":
    main()
