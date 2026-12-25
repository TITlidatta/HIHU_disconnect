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
    if messages[0].content.startswith("You answer questions from the user's own documents"):
        return from_documents(last.content)
    text = last.content if isinstance(last.content, str) else ""
    if last.type == "human" and "add a task" in text.lower():
        return [
            ("create_task", {"title": "Check the rollback plan", "due": "tomorrow 5pm", "project": "Alpha"})
        ]
    if last.type == "tool":
        return "I added the task."
    return "Three things changed in the **Alpha** plan this week:\n\n- The cutover window moved.\n- Rollback now reopens writes after the smoke tests.\n- Rohan owns the dashboard switch."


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
